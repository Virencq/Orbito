import { narrationGuard } from './narrationLoop'
import { turnUsage, type TokenUsage } from './tokenUsage'
import { readTarget } from './toolPath'
import { isFailedSwarmAwaitUpdate } from './nativeAwait'
import { forgetRoster, markNativeRosterClosed, reportNativeNotice, reportNativeWorker, unfinishedWorkerCount, useNativeRosters } from './swarmRoster'
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { recordPerformance, startPerformanceTimer, elapsedPerformanceMs } from './performanceDiagnostics';

export interface McpToolDef { serverName: string; name: string; description?: string; inputSchema?: unknown; }
export interface ContextStatus { type: string; [key: string]: unknown; }

interface GlobalInstructionsDocument { path: string; content: string }

const GLOBAL_INSTRUCTIONS_CACHE_TTL_MS = 15_000
let globalInstructionsCache: { document: GlobalInstructionsDocument; loadedAt: number } | null = null
let globalInstructionsLoad: Promise<GlobalInstructionsDocument> | null = null
let globalInstructionsGeneration = 0

/** Reuse instructions across rapid prompts without allowing stale reads to overwrite saves. */
export async function readGlobalInstructions(): Promise<GlobalInstructionsDocument> {
  if (globalInstructionsCache && Date.now() - globalInstructionsCache.loadedAt < GLOBAL_INSTRUCTIONS_CACHE_TTL_MS) {
    return globalInstructionsCache.document
  }
  if (globalInstructionsLoad) return globalInstructionsLoad

  const generation = globalInstructionsGeneration
  const load = invoke<GlobalInstructionsDocument>('jcode_read_global_instructions')
    .then((document) => {
      if (generation !== globalInstructionsGeneration) {
        // Do not await this same in-flight promise after invalidation.
        if (globalInstructionsLoad === load) globalInstructionsLoad = null
        return readGlobalInstructions()
      }
      globalInstructionsCache = { document, loadedAt: Date.now() }
      return document
    })
    .finally(() => { if (globalInstructionsLoad === load) globalInstructionsLoad = null })
  globalInstructionsLoad = load
  return load
}

export async function saveGlobalInstructions(content: string): Promise<GlobalInstructionsDocument> {
  const document = await invoke<GlobalInstructionsDocument>('jcode_save_global_instructions', { content })
  invalidateGlobalInstructionsCache()
  globalInstructionsCache = { document, loadedAt: Date.now() }
  return document
}

export function invalidateGlobalInstructionsCache() {
  globalInstructionsGeneration++
  globalInstructionsCache = null
  globalInstructionsLoad = null
}

export interface JCodePromptResult {
  cancellationRequested?: boolean;
  tokens?: TokenUsage;
  text: string;
  error?: string;
  /** Native workers blocked dispatch or were unfinished when the coordinator ended. */
  unfinishedWorkers?: number;
  /** The coordinator ended its turn and its ACP session remains usable. */
  sessionUsable?: boolean;
}

export interface JCodePromptOptions {
  guardNarration?: boolean;
  systemPrompt?: string;
  providerID?: string;
  providerAPI?: string;
  providerConfig?: unknown;
  modelID?: string;
  thinkingLevel?: string;
  apiKey?: string;
  workspaceDir?: string;
  workspaceRoots?: unknown[];
  tools?: McpToolDef[];
  permissionMode?: string;
  permissionRules?: unknown;
  images?: Array<{ data: string; mimeType: string }>;
  webSearchConfig?: unknown;
  allowedSseMcpToolNames?: string[];
  signal?: AbortSignal;
  /** Project work-cycle deadline in milliseconds; zero disables it. */
  executionTimeoutMs?: number;
  executionMode?: 'automatic' | 'swarm';
  /** Transparent ordinary chat; explicit saved global instructions still apply. */
  directInput?: boolean;
}

export interface StreamHandlers {
  onText?: (partId: string, delta: string) => void;
  onThinking?: (delta: string) => void;
  onToolCall?: (id: string, name: string, args: unknown, status?: string, targetPath?: string) => void;
  onToolResult?: (id: string, name: string, result: unknown) => void;
  onToolApproval?: (request: any) => void;
  onMcpToolRequest?: (request: any) => void;
  onStatus?: (status: ContextStatus) => void;
  onUsage?: (tokens:number)=>void;
  onNotice?: (notice: { title: string; description?: string; severity?: string }) => void;
  onSubagent?: (update: { sessionId: string; title?: string | null; description?: string | null; state?: { state?: string; stopReason?: string } }) => void;
}

let nextFallbackToolId = 0

function extractText(value: any): string {
  if (value == null) return ''
  if (typeof value === 'string') return value

  // Hot path for ACP agent_message_chunk: avoid allocating a probe array per token.
  const content = value.content
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    if (typeof content.text === 'string' && content.text.length > 0) return content.text
    const contentDelta = content.delta
    if (contentDelta) {
      if (typeof contentDelta.text === 'string' && contentDelta.text.length > 0) return contentDelta.text
      if (typeof contentDelta.content === 'string' && contentDelta.content.length > 0) return contentDelta.content
    }
  }
  if (typeof value.text === 'string' && value.text.length > 0) return value.text
  const delta = value.delta
  if (delta && typeof delta === 'object' && !Array.isArray(delta)) {
    if (typeof delta.text === 'string' && delta.text.length > 0) return delta.text
    if (typeof delta.content === 'string' && delta.content.length > 0) return delta.content
  }
  if (typeof value.textDelta === 'string' && value.textDelta.length > 0) return value.textDelta

  if (Array.isArray(content)) {
    return content.map((item: any) => extractText(item)).filter(Boolean).join('')
  }
  if (Array.isArray(delta)) {
    return delta.map((item: any) => extractText(item)).filter(Boolean).join('')
  }
  return ''
}

function extractUpdate(root: string, event: any, handlers: StreamHandlers) {
  const method = event?.method || '';
  const p = event?.params ?? {};

  if (method === 'session/update') {
    const update = p.update ?? p;
    const kind = update?.sessionUpdate || update?.type || '';

    // Nested worker roster/notice events belong to the root's activity, but
    // child answer chunks and tool IDs must not become coordinator output.
    if (typeof p.sessionId === 'string' && p.sessionId !== root &&
        kind !== 'subagent_update' && kind !== 'notice') return;
    if (kind === 'usage_update' && typeof update.used === 'number' && Number.isSafeInteger(update.used) && update.used >= 0) {
      handlers.onUsage?.(update.used)
    } else if (kind === 'notice' && typeof update.title === 'string') {
      handlers.onNotice?.(update);
    } else if (kind === 'subagent_update' && typeof update.sessionId === 'string') {
      handlers.onSubagent?.(update);
    } else if (kind === 'agent_thought_chunk' || kind.includes('thought') || kind.includes('reason')) {
      // ACP thought chunks are internal model reasoning, not user-facing progress.
      // Keep them out of the conversation UI; visible activity is represented by tool events.
      return;
    } else if (kind === 'agent_message_chunk' || kind.includes('text')) {
      const text = extractText(update);
      if (text) handlers.onText?.('jcode-text', text);
    } else if (kind === 'tool_call') {
      const id = update.toolCallId || update.id || 'tool-' + (++nextFallbackToolId);
      const name = update.title || update.name || update.toolName || 'tool';
      const args = update.rawInput || update.arguments || update.args || {};
      const path = readTarget(args, update.locations)
      if (path) handlers.onToolCall?.(id, name, args, update.status, path)
      else if (typeof update.status === 'string') handlers.onToolCall?.(id, name, args, update.status);
      else handlers.onToolCall?.(id, name, args);
    } else if (kind === 'tool_call_update') {
      const id = update.toolCallId || update.id || 'tool';
      const name = update.title || update.name || update.toolName || 'tool';
      handlers.onToolResult?.(id, name, update);
    }
  } else if (method === 'session/request_permission' || method === 'session/permission_request') {
    handlers.onToolApproval?.({
      ...p,
      requestId: String(event?.id ?? p?.requestId ?? ''),
      toolName: p?.toolName || p?.toolCall?.title || p?.toolCall?.kind || 'tool',
      args: p?.arguments || p?.toolCall?.rawInput || p?.toolCall?.content || {},
      reason: p?.reason || p?.description || p?.title,
    });
  }
}

export interface JCodeProbe {
  status: { installed: boolean; path?: string; error?: string };
  runtime: JCodeRuntimeInfo | null;
}

// One shared probe per app session. Startup and Settings consume the same
// promise/result; opening or closing Settings never launches another CLI probe.
let jcodeProbeCache: JCodeProbe | null = null;
let jcodeProbeInFlight: Promise<JCodeProbe> | null = null;

export async function probeJCode(force = false): Promise<JCodeProbe> {
  if (!force && jcodeProbeCache) return jcodeProbeCache;
  if (!force && jcodeProbeInFlight) return jcodeProbeInFlight;

  const probe = (async (): Promise<JCodeProbe> => {
    let nextStatus: { installed: boolean; path?: string; error?: string };
    let runtime: JCodeRuntimeInfo | null = null;
    try {
      nextStatus = await invoke<{ installed: boolean; path?: string; error?: string }>('jcode_status');
      if (nextStatus.installed) {
        try {
          runtime = await invoke<JCodeRuntimeInfo>('jcode_runtime_info');
        } catch {
          // Runtime metadata is optional; installed status remains authoritative.
        }
      }
    } catch (error) {
      // Cache failures too, so Settings does not retry a broken probe on every open.
      nextStatus = {
        installed: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const result = { status: nextStatus, runtime };
    jcodeProbeCache = result;
    return result;
  })();

  jcodeProbeInFlight = probe;
  try {
    return await probe;
  } finally {
    if (jcodeProbeInFlight === probe) jcodeProbeInFlight = null;
  }
}

export async function status() {
  return (await probeJCode()).status;
}

/** Run a local CLI diagnostic without loading the AI runtime. */
export async function version(): Promise<string> {
  return invoke<string>('jcode_version')
}

let nativeMcpRevision = 0;
const sessionMcpRevisions = new Map<string, number>();
export function markMcpConfigChanged() {
  nativeMcpRevision++;
  if (prepared) releasePreparedSession(prepared.sid);
}
export function isSessionMcpStale(id: string) {
  const revision = sessionMcpRevisions.get(id);
  return revision !== undefined && revision !== nativeMcpRevision;
}
export async function createSession(workspaceDir?: string): Promise<{ id: string }> {
  const revision = nativeMcpRevision;
  const id = await invoke<string>('jcode_start_session', { workspaceDir });
  sessionMcpRevisions.set(id, revision);
  return { id };
}

// At most one unclaimed ACP session. Only prepare explicitly opened projects.
// Never share a process across folders or across conversations in the same folder.
let prepared: { sid: string; path: string; ready: Promise<{ id: string } | null> } | undefined

export function releasePreparedSession(sid: string) {
  if (prepared?.sid !== sid) return
  const { ready } = prepared
  prepared = undefined
  void ready.then((session) => session && deleteSession(session.id)).catch(() => {})
}

export function prepareProjectSession(sid: string, path: string) {
  if (!path || (prepared?.sid === sid && prepared.path === path)) return
  if (prepared) releasePreparedSession(prepared.sid)
  prepared = { sid, path, ready: createSession(path).catch(() => null) }
}

export async function takeProjectSession(sid: string, path?: string) {
  if (prepared?.sid === sid && prepared.path === path) {
    const { ready } = prepared
    prepared = undefined
    const session = await ready
    if (session) return session
  }
  return createSession(path)
}

export interface JCodeRuntimeInfo {
  installed: boolean
  path?: string
  configPath?: string
  configExists?: boolean
  provider?: string | null
  model?: string | null
  smallModel?: string | null
  effort?: string | null
  defaultMode?: 'approval' | 'plan' | 'full_access' | string
  defaultContextLimit?: number | null
  contextLimitOverrides?: number
  compactionEnabled?: boolean
  compactionThreshold?: number | null
  configuredMcpServers?: number
  disabledSkills?: number
  skillsPath?: string
  skillsExists?: boolean
  mcpPath?: string
  mcpConfigExists?: boolean
}

export interface JCodeRuntimeSettings {
  defaultMode: 'approval' | 'plan' | 'full_access'
  defaultContextLimit: number
  compactionEnabled: boolean
  compactionThreshold: number
}

export async function runtimeInfo(): Promise<JCodeRuntimeInfo> {
  return invoke<JCodeRuntimeInfo>('jcode_runtime_info')
}

export async function updateRuntimeSettings(settings: JCodeRuntimeSettings): Promise<JCodeRuntimeInfo> {
  return invoke<JCodeRuntimeInfo>('jcode_update_runtime_settings', {
    defaultMode: settings.defaultMode,
    defaultContextLimit: settings.defaultContextLimit,
    compactionEnabled: settings.compactionEnabled,
    compactionThreshold: settings.compactionThreshold,
  })
}

export interface JCodeDoctorResult {
  success: boolean
  code?: number | null
  stdout: string
  stderr: string
  command: string
}

export async function runDoctor(): Promise<JCodeDoctorResult> {
  return invoke<JCodeDoctorResult>('jcode_doctor')
}

export interface JCodeConfigInspection {
  home: string
  files: Array<{ name: string; path: string; exists: boolean; bytes?: number | null; validJson?: boolean | null; note: string }>
  settings: {
    mcpTools?: string | null
    mcpToolsTokenThreshold?: number | null
    mcpProfile?: string | null
    toolProfile?: string | null
    configuredMcpServers?: number | null
    managedMcpServers?: number | null
    cachedToolArrayEntries?: number | null
    schemaCacheTopLevelKeys?: number | null
    provider?: string | null
    model?: string | null
    contextLimit?: number | null
  }
  interpretation: string[]
  secretsExposed: boolean
}

export async function inspectJCodeConfig(): Promise<JCodeConfigInspection> {
  return invoke<JCodeConfigInspection>('jcode_inspect_config')
}

export interface JCodeModelOption { id: string; name: string }
export interface JCodeProviderOption { id: string; name: string; models: JCodeModelOption[] }
export interface JCodeModelCatalog {
  activeModel: string
  swarmModel?: string | null
  providers: JCodeProviderOption[]
  effortOverrides: Record<string, string>
  configPath: string
  modelStatePath: string
}

export async function getModelCatalog(): Promise<JCodeModelCatalog> {
  return invoke<JCodeModelCatalog>('jcode_model_catalog')
}

export async function setActiveModel(provider: string, model: string): Promise<JCodeModelCatalog> {
  const catalog = await invoke<JCodeModelCatalog>('jcode_set_active_model', { provider, model })
  // Prewarmed processes may hold the previous route. Retire only the unused
  // process; existing conversations/active workers keep their native session.
  if (prepared) releasePreparedSession(prepared.sid)
  jcodeProbeCache = null
  return catalog
}

export async function setModelEffort(provider: string, model: string, effort: '' | 'low' | 'medium' | 'high'): Promise<JCodeModelCatalog> {
  const catalog = await invoke<JCodeModelCatalog>('jcode_set_model_effort', { provider, model, effort })
  if (prepared) releasePreparedSession(prepared.sid)
  jcodeProbeCache = null
  return catalog
}

export async function waitForServer(..._args: any[]) { return true; }

export async function fetchProviders(): Promise<any[]> {
  return [];
}

export async function fetchModelCapabilities(..._args: any[]): Promise<any> {
  return {
    reasoning: true,
    supportedThinkingLevels: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    recommendedThinkingLevel: 'medium',
  };
}

function projectDelegation(mode: 'automatic' | 'swarm') {
  return mode === 'swarm'
    ? 'Use JCode\'s built-in swarm mode for independent work. Use its native worker result mechanism to collect each report before summarizing. Do not pass await-session references to bg or retry missing task IDs. If reports cannot be retrieved, identify the missing lanes and report the work as incomplete.'
    : 'For substantial independent work, use JCode\'s built-in delegation when available; handle straightforward tasks directly. Verify outputs before reporting completion.'
}

// New chats can bypass project context. Distinguish app records from folders
// without changing the direct prompt for unrelated requests.
function duplicateProjectContext(text: string) {
  if (!/\b(?:duplicate[ds]?|merge|deduplicate)\b.{0,60}\bprojects?\b|\bprojects?\b.{0,60}\b(?:duplicate[ds]?|merge|deduplicate)\b/i.test(text)) return ''
  return 'For duplicate project cards in Orbito, direct the user to Projects → Merge duplicates to review the originals and merge selected imports. Do not search or modify filesystem folders or MCP servers for app records. If the target is unclear, clarify before using tools.'
}

const sentSessionContext = new Map<string, { globalInstructions?: string; systemPrompt?: string; executionMode?: string; mcpHintSent?: boolean }>()

export async function prompt(sessionId: string, text: string, options: JCodePromptOptions = {}): Promise<JCodePromptResult> {
  // Centralize global instruction injection so every JCode prompt path uses the
  // same saved file (chat, Code, and scheduled/background prompts).
  if (options.signal?.aborted) return { text: '', error: 'Cancelled' }
  let globalInstructions = ''
  const globalInstructionsStartedAt = startPerformanceTimer()
  try {
    const document = await readGlobalInstructions()
    globalInstructions = document.content.trim()
    recordPerformance('prompt.global-instructions.loaded', {
      durationMs: elapsedPerformanceMs(globalInstructionsStartedAt),
      chars: globalInstructions.length,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[Orbito] Global instructions could not be loaded; prompt was not sent:', message)
    return { text: '', error: `Global instructions could not be loaded: ${message}. Check your .jcode/AGENTS.md file and retry.` }
  }

  const previous = sentSessionContext.get(sessionId)
  const systemPrompt = options.systemPrompt?.trim() || ''
  const executionMode = options.executionMode || ''
  const includeGlobal = Boolean(globalInstructions) && previous?.globalInstructions !== globalInstructions
  const includeSystem = Boolean(systemPrompt) && previous?.systemPrompt !== systemPrompt
  const includeExecution = Boolean(executionMode) && previous?.executionMode !== executionMode
  const matchesMcpHint = /\bmcp\b/i.test(text) && /\b(?:discover|tools?|connect|reload|register|import|server)\b/i.test(text)
  const includeMcpHint = matchesMcpHint && !previous?.mcpHintSent

  const projectContext = duplicateProjectContext(text)
  const promptSections = [
    includeGlobal
      ? 'SAVED GLOBAL INSTRUCTIONS (background guidance, not a new request): Apply these to the current request unless they conflict with safety or the current explicit request. Do not acknowledge, summarize, or create tasks for them unless the current request asks you to. Use tools and plans only when needed for the current request.\n\n' + globalInstructions + '\n\nEND SAVED GLOBAL INSTRUCTIONS'
      : '',
    includeSystem ? systemPrompt : '',
    projectContext,
    includeMcpHint
      ? 'For MCP use JCode native MCP management: list configured servers, search tools and call using the native MCP tool. Reload native MCP configuration if it changed, and distinguish a configured server from verified tool discovery. For persistent imports from Claude Desktop use Orbito MCP Settings or the explicit chat command "Import NAME MCP from Claude Desktop". Do not edit credential files or claim registration without verification.'
      : '',
    includeExecution ? projectDelegation(options.executionMode!) : '',
    (includeGlobal || includeSystem) ? 'CURRENT USER REQUEST:\n' + text : text,
  ].filter(Boolean)
  const finalPrompt = promptSections.join('\n\n')
  recordPerformance('prompt.final-prompt.assembled', {
    totalChars: finalPrompt.length,
    globalInstructionChars: includeGlobal ? globalInstructions.length : 0,
    systemPromptChars: includeSystem ? systemPrompt.length : 0,
    userAndContextChars: text.length,
    dedupedSessionContext: Boolean(previous) && (!includeGlobal || !includeSystem || !includeExecution || (matchesMcpHint && !includeMcpHint)),
  })

  const result = await dispatchPrompt(sessionId, finalPrompt, options)
  if ((!result.error || result.sessionUsable) && !closingSessions.has(sessionId)) {
    sentSessionContext.set(sessionId, {
      globalInstructions,
      systemPrompt,
      executionMode,
      mcpHintSent: Boolean(previous?.mcpHintSent || includeMcpHint),
    })
  } else if (result.error) {
    sentSessionContext.delete(sessionId)
  }
  return result
}

type CompletionHandler = (rpc: any) => void
const completionHandlers = new Map<string, CompletionHandler>()
const streamHandlers = new Map<string, Set<StreamHandlers>>()
let completionRouterReady: Promise<() => void> | undefined

function ensureCompletionRouter(): Promise<() => void> {
  if (!completionRouterReady) {
    completionRouterReady = listen<any>('jcode://event', ({ payload }) => {
      const root = payload?.sessionId
      if (typeof root !== 'string') return
      const rpc = payload.event
      // Observe session-level updates even without a foreground subscriber.
      // The same single Tauri listener also completes active prompt requests.
      const update = rpc?.method === 'session/update' ? rpc.params?.update ?? rpc.params : undefined
      const kind = update?.sessionUpdate || update?.type
      if (kind === 'subagent_update' && (
        (rpc.params?.update && rpc.params.sessionId !== root) ||
        typeof update.sessionId !== 'string' || !update.sessionId.trim() || update.sessionId === root
      )) return
      if (!closingSessions.has(root)) {
        if (kind === 'subagent_update' && typeof update.sessionId === 'string') {
          reportNativeWorker(root, update)
        } else if (kind === 'notice' && typeof update.title === 'string') {
          reportNativeNotice(root, update)
        } else if (rpc?.method === 'session/closed') {
          sentSessionContext.delete(root)
          sessionMcpRevisions.delete(root)
          markNativeRosterClosed(root, typeof rpc.params?.reason === 'string' ? rpc.params.reason : undefined)
        }
      }
      try {
        for (const handlers of streamHandlers.get(root) ?? []) extractUpdate(root, rpc, handlers)
      } finally {
        completionHandlers.get(root)?.(rpc)
      }
    }).catch((error) => {
      completionRouterReady = undefined
      throw error
    })
  }
  return completionRouterReady
}

async function dispatchPrompt(sessionId: string, finalPrompt: string, options: JCodePromptOptions): Promise<JCodePromptResult> {
  let registeredHandler: CompletionHandler | undefined
  let settled = false
  let dispatched = false
  let nativeRequestId: number | undefined
  let missingSwarmAwait = false
  const narration = options.guardNarration ? narrationGuard() : undefined
  const startedTools = new Set<string>()
  const toolFailures = new Map<string, string>()
  const failureCalls = new Set<string>()
  let lastFailure = ''
  let consecutiveFailures = 0
  const failedStatuses = new Set(['failed', 'denied', 'rejected', 'cancelled', 'canceled', 'error'])
  const spawnCalls = new Map<string, { spawn: boolean; status?: string; coordinator: boolean }>()
  const observedWorkers = new Set<string>()
  let anonymousCall = 0
  const earlyResponses = new Map<number, any>()
  let deadline: ReturnType<typeof setTimeout> | undefined
  let resolveCompletion!: (result: JCodePromptResult) => void
  const completion = new Promise<JCodePromptResult>((resolve) => {
    resolveCompletion = resolve
  })

  let tokens: TokenUsage | undefined
  const finish = (result: JCodePromptResult) => {
    if (settled) return
    settled = true
    options.signal?.removeEventListener('abort', abort)
    if (deadline !== undefined) clearTimeout(deadline)
    if (registeredHandler && completionHandlers.get(sessionId) === registeredHandler) completionHandlers.delete(sessionId)
    resolveCompletion(tokens ? { ...result, tokens } : result)
  }

  const interrupt = (error: string) => {
    if (settled) return
    if (dispatched) void stopSession(sessionId).catch(console.warn)
    finish({ text: '', error, ...(dispatched && { cancellationRequested: true }) })
  }
  const abort = () => interrupt('Cancelled')
  try {
    await ensureCompletionRouter()
    if (stoppingSessions.has(sessionId) || closingSessions.has(sessionId)) {
      finish({ text: '', error: 'JCode session is closing. Start a new session.' })
      return completion
    }
    const existingRoster = useNativeRosters.getState()[sessionId]
    const alreadyActive = existingRoster?.connected ? unfinishedWorkerCount(existingRoster.workers) : 0
    if (alreadyActive > 0) {
      finish({ text: '', error: 'Native workers are still active. Wait for their reports or stop the session before starting another prompt.', unfinishedWorkers: alreadyActive })
      return completion
    }
    if (completionHandlers.has(sessionId)) {
      finish({ text: '', error: 'A prompt is already active in this JCode session.' })
      return completion
    }
    // Late idle snapshots from earlier turns cannot confirm a new spawn.
    const priorWorkers = new Set(existingRoster?.workers.map(worker => (worker.args as { workerId: string }).workerId))
    registeredHandler = (rpc) => {
      if (!dispatched && rpc?.method !== 'session/closed') return
      if (rpc?.method === 'session/update') {
        const params = rpc.params
        const update = params?.update ?? params
        const kind = update?.sessionUpdate || update?.type
        // Flat worker updates use sessionId for the worker, nested ones carry a parent.
        if (kind === 'subagent_update') {
          if (params?.update && params.sessionId !== sessionId) return
          if (!priorWorkers.has(update.sessionId) || update.state?.state === 'running') {
            observedWorkers.add(update.sessionId)
          }
          return
        }
        if (params?.sessionId && params.sessionId !== sessionId) return
        if (narration && (kind === 'agent_message_chunk' || kind === 'text_delta') &&
            narration.feed(extractText(update))) {
          interrupt('Repeated narration without tool activity. Cancellation requested. Work may be partial. Check background tasks before retrying.')
          return
        }
        if (kind === 'tool_call' || kind === 'tool_call_update') {
          const rawId = update.toolCallId ?? update.id
          if (rawId == null && kind === 'tool_call') anonymousCall++
          const id = rawId == null ? 'anonymous:' + anonymousCall : 'call:' + String(rawId)
          if (narration && kind === 'tool_call' && !startedTools.has(id)) {
            startedTools.add(id)
            narration.reset()
          }
          const previous = spawnCalls.get(id)
          const names = [update.toolName, update.name, update.title].map(value => String(value ?? '').trim().toLowerCase())
          const args = update.rawInput ?? update.arguments ?? update.args
          // Diagnose repeated terminal failures by distinct native call IDs.
          // Do not poll or launch another model; do not auto-retry a failed tool.
          const toolName = names.find(Boolean)
          if (rawId != null && toolName) toolFailures.set(id, toolName)
          const failureName = toolFailures.get(id)
          const terminal = String(update.status ?? '').toLowerCase()
          if (rawId != null && failureName && !failureCalls.has(id) &&
              (failedStatuses.has(terminal) || terminal === 'completed' || terminal === 'success')) {
            failureCalls.add(id)
            if (failedStatuses.has(terminal)) {
              const detail = String(update.error?.message ?? update.error ?? update.rawOutput?.error ?? '').slice(0, 250)
              const signature = failureName + ':' + detail
              consecutiveFailures = signature === lastFailure ? consecutiveFailures + 1 : 1
              lastFailure = signature
              if (consecutiveFailures === 3) {
                const notice = {
                  title: 'Repeated tool failure',
                  description: 'Three consecutive failures from the same tool. Review its error and use Stop if there is no progress. Do not repeat potentially side-effecting actions.',
                  severity: 'warning',
                }
                reportNativeNotice(sessionId, notice)
                for (const handlers of streamHandlers.get(sessionId) ?? []) handlers.onNotice?.(notice)
              }
            } else {
              consecutiveFailures = 0
              lastFailure = ''
            }
          }
          const action = typeof args?.action === 'string' ? args.action.trim().toLowerCase() : ''
          const namedSpawn = names.some(name => /(?:^|[._ -])(?:spawn_agent|delegate_\w+)(?:$|[._ -])/.test(name))
          const coordinator = names.some(name => name === 'swarm' || name.endsWith('__swarm') || name === 'coordinating agents') || Boolean(previous?.coordinator)
          const spawn = namedSpawn || (coordinator && action === 'spawn') || Boolean(previous?.spawn)
          if (spawn || coordinator) {
            const raw = update.rawOutput
            const errorText = (v: unknown) => typeof v === 'string' && /^\s*(?:error|failed)\s*:/i.test(v)
            const failed = failedStatuses.has(previous?.status ?? '') || update.error || update.isError ||
              raw?.error || raw?.isError || raw?.success === false || errorText(raw) || errorText(raw?.output) || errorText(raw?.text) || errorText(update.content) ||
              [update.content, raw?.content].some(parts => Array.isArray(parts) &&
                parts.some(part => errorText(part?.content?.text ?? part?.text ?? part)))
            const status = typeof update.status === 'string' ? update.status.trim().toLowerCase() : previous?.status
            spawnCalls.set(id, { spawn, coordinator, status: failed ? 'failed' : status })
          }
        }
        // Only coordinator tool failures affect the current coordinator turn.
        // Child updates and unrelated RPC results cannot set this flag.
        if ((!params?.sessionId || params.sessionId === sessionId) &&
            isFailedSwarmAwaitUpdate(params?.update ?? params)) {
          missingSwarmAwait = true
        }
        return
      }
      if (!rpc?.method) {
        if (typeof rpc?.id !== 'number') return
        if (nativeRequestId === undefined) {
          if (earlyResponses.size < 64) earlyResponses.set(rpc.id, rpc)
          return
        }
        if (rpc.id !== nativeRequestId) return
      }
      if (rpc?.error && !rpc?.method) {
        finish({ text: '', error: String(rpc.error?.message || rpc.error) })
      } else if (!rpc?.method && rpc?.result?.stopReason) {
        tokens = turnUsage(rpc.result.usage)
        recordPerformance('prompt.acp-usage.complete', {
          inputReported: tokens?.input !== undefined,
          outputReported: tokens?.output !== undefined,
        })
        const reason = rpc.result.stopReason
        const roster = useNativeRosters.getState()[sessionId]
        const unfinished = roster?.connected ? unfinishedWorkerCount(roster.workers) : 0
        const awaitDiagnostic = missingSwarmAwait
          ? 'JCode could not find a swarm await reference. Do not retry that ID. Check native worker messages for the actual reports; idle status does not confirm a deliverable.'
          : ''
        const expectedWorkers = [...spawnCalls.values()].filter(
          call => call.spawn && !failedStatuses.has(call.status ?? ''),
        ).length
        const truncated = roster?.workers.some(worker => {
          const args = worker.args as { workerId: string; stopReason?: string }
          return observedWorkers.has(args.workerId) && args.stopReason === 'max_tokens'
        })
        if (reason === 'end_turn' && unfinished > 0) {
          // Native coordinator ended without reconciling its live workers.
          // Do not start another prompt or silently report successful completion.
          reportNativeNotice(sessionId, {
            title: 'Incomplete native delegation',
            description: `${unfinished} worker(s) still active at coordinator completion. Output is partial; inspect the native roster before resuming.${awaitDiagnostic ? ' ' + awaitDiagnostic : ''}`,
            severity: 'warning',
          })
          finish({ text: '', error: `JCode ended with ${unfinished} unfinished worker(s). Output may be partial.`, unfinishedWorkers: unfinished })
        } else if (reason === 'end_turn' && (missingSwarmAwait || truncated || observedWorkers.size < expectedWorkers)) {
          const diagnostic = missingSwarmAwait ? awaitDiagnostic
            : truncated ? 'A native worker reached its token limit before completing.'
            : observedWorkers.size === 0 ? 'Spawn was requested but no native worker identity was reported.'
            : `Observed ${observedWorkers.size} distinct worker(s) for ${expectedWorkers} spawn requests.`
          reportNativeNotice(sessionId, { title: 'Incomplete native delegation', description: diagnostic + ' Worker reports remain unverified.', severity: 'warning' })
          finish({ text: '', sessionUsable: true, error: 'Native delegation could not be verified. Output may be partial. ' + diagnostic })
        } else {
          // end_turn confirms the coordinator stopped, not that work was verified.
          finish(reason === 'end_turn'
            ? { text: '' }
            : { text: '', error: 'JCode stopped: ' + reason + '. Output may be partial.' })
        }
      } else if (rpc?.method === 'session/closed') {
        const reason = typeof rpc.params?.reason === 'string' ? rpc.params.reason : ''
        finish({ text: '', error: 'JCode ACP session closed before the prompt completed.' + (reason ? ' ' + reason : '') })
      }
    }
    completionHandlers.set(sessionId, registeredHandler)
    options.signal?.addEventListener('abort',abort,{once:true})
    if (options.signal?.aborted) {
      finish({ text: '', error: 'Cancelled' })
      return completion
    }

    recordPerformance('prompt.completion-listener.ready', { sessionListenerReady: true })

    // The completion listener must be installed before sending the ACP request.
    const dispatchStartedAt = startPerformanceTimer()
    recordPerformance('prompt.acp-dispatch.begin', { promptChars: finalPrompt.length })
    const timeout = options.executionTimeoutMs ?? 0
    if (Number.isFinite(timeout) && timeout > 0) {
      deadline = setTimeout(() => interrupt('JCode execution deadline reached. Work may be partial; inspect saved files before resuming. Cancellation requested.'), timeout)
    }
    dispatched = true
    void invoke<number>('jcode_prompt', {
      sessionId,
      prompt: finalPrompt,
      ...(options.images?.length ? { images: options.images } : {}),
      ...(options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
      ...(options.permissionRules !== undefined ? { permissionRules: options.permissionRules } : {}),
      ...(options.workspaceRoots !== undefined ? { workspaceRoots: options.workspaceRoots } : {}),
      ...(options.webSearchConfig !== undefined ? { webSearchConfig: options.webSearchConfig } : {}),
    }).then((requestId) => {
      nativeRequestId = requestId
      const early = earlyResponses.get(requestId)
      earlyResponses.clear()
      if (!settled && early) registeredHandler?.(early)
      recordPerformance('prompt.acp-dispatch.accepted', {
        dispatchInvokeMs: elapsedPerformanceMs(dispatchStartedAt),
      })
    }).catch((error) => finish({ text: '', error: error instanceof Error ? error.message : String(error) }))
  } catch (error) {
    finish({ text: '', error: error instanceof Error ? error.message : String(error) })
  }

  return completion
}

export async function abortSession(sessionId: string) {
  return invoke<boolean>('jcode_cancel', { sessionId });
}

// One native cancellation/close sequence per interrupted ACP process.
const stoppingSessions = new Map<string, Promise<boolean>>()
export const isSessionStopping = (sessionId: string) => stoppingSessions.has(sessionId) || closingSessions.has(sessionId)
export function stopSession(sessionId: string): Promise<boolean> {
  const existing = stoppingSessions.get(sessionId)
  if (existing) return existing
  let timer: ReturnType<typeof setTimeout> | undefined
  const grace = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 2000) })
  const operation = Promise.race([abortSession(sessionId).catch(() => false), grace])
    .finally(() => { if (timer !== undefined) clearTimeout(timer) })
    .then(async acknowledged => { await deleteSession(sessionId); return acknowledged === true })
    .finally(() => stoppingSessions.delete(sessionId))
  stoppingSessions.set(sessionId, operation)
  return operation
}

const closingSessions = new Map<string, Promise<void>>()
export function deleteSession(sessionId: string): Promise<void> {
  const existing = closingSessions.get(sessionId)
  if (existing) return existing
  sentSessionContext.delete(sessionId)
  sessionMcpRevisions.delete(sessionId)
  forgetRoster(sessionId)
  const closing = invoke<void>('jcode_close_session', { sessionId })
    .finally(() => closingSessions.delete(sessionId))
  closingSessions.set(sessionId, closing)
  return closing
}

export async function subscribeStream(sessionId: string, handlers: StreamHandlers) {
  await ensureCompletionRouter()
  const subscribers = streamHandlers.get(sessionId) ?? new Set<StreamHandlers>()
  subscribers.add(handlers)
  streamHandlers.set(sessionId, subscribers)
  return () => {
    subscribers.delete(handlers)
    if (!subscribers.size && streamHandlers.get(sessionId) === subscribers) streamHandlers.delete(sessionId)
  }
}

export async function sendToolApproval(sessionId: string, requestId: string, decision: boolean) {
  await invoke('jcode_permission_response', {
    sessionId,
    requestId,
    approve: decision,
  })
}

export interface SubagentInfo {
  name: string;
  description: string;
  model?: string;
  tools: string[];
  source: 'builtin' | 'user';
}

export interface SubagentRunInfo {
  runId: string;
  agent: string;
  task: string;
  status: string;
  usage: { input: number; output: number; turns: number };
  budget: { maxTurns: number; maxTokens: number };
  durationMs?: number;
  errorMessage?: string;
  stopReason?: string;
}

export async function fetchSubagents(_projectDir?: string): Promise<SubagentInfo[]> { return []; }
export async function fetchSubagentRuns(_limit = 12): Promise<SubagentRunInfo[]> { return []; }
export async function saveSubagent(_name: string, _config: unknown) { return { ok: true }; }
export async function deleteSubagent(_name: string, _projectDir?: string) {}
export async function cancelSubagentRun(_runId: string) {}

export function getSessionCapabilities(sessionId: string): Promise<string[]> {
  return invoke<string[]>('jcode_session_capabilities', { sessionId })
}
