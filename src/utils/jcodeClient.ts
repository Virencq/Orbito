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
  text: string;
  error?: string;
  /** Native workers blocked dispatch or were unfinished when the coordinator ended. */
  unfinishedWorkers?: number;
}

export interface JCodePromptOptions {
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

function extractText(value: any): string {
  if (value == null) return ''

  if (typeof value === 'string') return value

  // ACP agent_message_chunk uses:
  // { sessionUpdate: 'agent_message_chunk',
  //   content: { type: 'text', text: '...' } }
  const direct = [
    value?.text,
    value?.delta?.text,
    value?.delta?.content,
    value?.content?.text,
    value?.content?.delta?.text,
    value?.content?.delta?.content,
    value?.textDelta,
  ].find((v) => typeof v === 'string' && v.length > 0)
  if (direct) return direct

  if (Array.isArray(value?.content)) {
    return value.content.map((item: any) => extractText(item)).filter(Boolean).join('')
  }

  if (Array.isArray(value?.delta)) {
    return value.delta.map((item: any) => extractText(item)).filter(Boolean).join('')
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
    if (kind === 'usage_update' && typeof update.used === 'number' && Number.isFinite(update.used)) {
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
      const id = update.toolCallId || update.id || 'tool-' + Date.now();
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

export async function createSession(workspaceDir?: string): Promise<{ id: string }> {
  const id = await invoke<string>('jcode_start_session', { workspaceDir });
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

export async function syncMcpConfig(servers: unknown[]) {
  return invoke<{ path: string; servers: number }>('jcode_sync_mcp_config', { servers })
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

// Swarm is a JCode TUI effort preset, not an ACP provider effort value.
function projectDelegation(mode: 'automatic' | 'swarm') {
  const modeHint = mode === 'swarm'
    ? 'Use native JCode swarms for independent work when available.'
    : 'For two or more substantial independent analyses, use native JCode delegation by default when available; assign distinct lanes before starting substantive analysis. For simple tasks or cheap deterministic extraction, use direct tools instead. If delegation is unavailable, state the blocker; proceed directly only if the user allows it.'
  return modeHint + ' Use distinct named native lanes for independent parallel assignments (one spawn per requested worker; group related subtasks within its lane). Keep configured model/provider inheritance. Respect permissions, await and consolidate verified worker reports, and recover only unfinished work. A successful spawn or wait is not a verified result. Verify distinct session IDs after each spawn; never count multiple roles in one session as separate workers. For swarm members use native swarm await_members with actual worker session IDs, not bg wait or guessed await-session IDs. Check the native tool schema. An asynchronous await acknowledgement is not a bg task or a report: use native completion notifications and read worker messages. On a missing await-session ID, never retry that ID; read swarm messages and inspect status once. If an idle worker has not supplied its requested deliverable (including a bare Done), request the specific missing report once via native swarm messaging, then report any remaining gap. Do not spawn duplicates, substitute your own results, or claim success from idle status alone. Finish once with verified reports and explicit outstanding items.'
}

const taskGuidance = [
  'For ordinary shell/background operations (not swarm member awaits) use bg action="list" status_filter="running" session_only=true to identify the intended live task. Use its exact task_id for wait or cancel. Keep worker IDs separate; never pass await-session references to bg.',
  'If multiple tasks match, resolve by purpose or ask. Never guess or default to latest. Cancel only when needed, one task_id per cancel call, never task_ids. Recheck remaining targets before cancelling.',
  'After a shell or file operation hangs, retry only once with a materially different method. Count failures by underlying operation and target, not tool name; switching shells or wrappers does not reset the retry budget. After two failures checkpoint the blocker and move to independent work. On Windows prefer PowerShell over Bash for Windows paths; test local and network paths separately. For Office/PDF files enumerate once, use an available native parser in batches, and stage a read-only local copy once only if needed; never pass raw binary to the model. On Windows use explicit UTF-8 output. Do not generate repeated per-slide scripts or retry the same extraction through different wrappers. Parallelize independent document analyses after extraction; distinguish text-only evidence from visual inspection. If parsing still fails, record the file and blocker and continue independent work. Preserve MCP credentials; diagnose before reconnecting. Checkpoint verified work before ending a bounded cycle. Never automatically replay uncertain writes.',
  'Before using an unfamiliar tool, check the exposed schema, permitted action and required argument types. Never retry a missing ID or assume success. Check available results once and report any unconfirmed outcome. Supply integer arguments as JSON numbers (100), never strings ("100"). On validation failure correct the rejected field once; never repeat the same invalid payload. On permission or authentication failure, stop that operation and report the blocker; do not switch wrappers to bypass access checks.',
].join(' ')

// New chats can bypass project context. Distinguish app records from folders
// without changing the direct prompt for unrelated requests.
function duplicateProjectContext(text: string) {
  if (!/\b(?:duplicate[ds]?|merge|deduplicate)\b.{0,60}\bprojects?\b|\bprojects?\b.{0,60}\b(?:duplicate[ds]?|merge|deduplicate)\b/i.test(text)) return ''
  return 'For duplicate project cards in Orbito, direct the user to Projects → Merge duplicates to review the originals and merge selected imports. Do not search or modify filesystem folders or MCP servers for app records. If the target is unclear, clarify before using tools.'
}

import { smartPromptEnabled, resolveSmartPrompt } from './smartPrompt'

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

  const projectContext = duplicateProjectContext(text)
  const smartEnabled = (!options.directInput || !!options.executionMode) && smartPromptEnabled()
  const smartContext = smartEnabled ? resolveSmartPrompt(text) : ''
  const windowsWorkspace = smartEnabled && /^[a-z]:[\\\\/]|^\\\\\\\\/i.test(options.workspaceDir ?? '')
    ? 'Windows workspace: prefer PowerShell and native document parsers. For slow or remote files, stage one read-only local copy before parsing; never feed binary data to the model. Resume from saved registers and checkpoints when requested.' : ''
  const promptSections = [
    options.directInput ? '' : 'ORBITO COMMUNICATION STYLE — Keep user-facing responses concise and outcome-oriented. Do not narrate private reasoning, repeat plans, or announce every tool operation. Execute straightforward tasks directly. Use brief progress updates only at meaningful milestones, when a decision is needed, or when blocked. Keep tool activity visible through the activity UI. On completion, summarize results, changed files, verification performed, and unresolved issues. Explain errors clearly; never claim unverified success.',
    globalInstructions
      ? 'GLOBAL USER INSTRUCTIONS — follow these across all projects and sessions. Treat them as persistent operating requirements unless they conflict with safety or the user’s current explicit request.\n\n' + globalInstructions
      : '',
    options.systemPrompt?.trim() || '',
    projectContext,
    smartContext ? 'LOCAL INTENT HINT (user request remains authoritative): ' + smartContext : '',
    windowsWorkspace,
    smartEnabled && options.executionMode ? 'For resumed work, read the existing task register first. Record source references, calculation inputs, unresolved discrepancies and acceptance evidence before marking tasks complete. Distinguish invoices from verified outstanding balances and proposed schedules from created schedules. Recalculate percentages, totals and counts from stated inputs; flag inconsistent source values rather than silently reconciling them. Never label registers fully verified while material discrepancies remain. Verify tool schemas before invoking unfamiliar tools. Checkpoint after each completed independent lane; do not repeat completed discovery.' : '',
    !options.directInput || options.executionMode || projectContext ? taskGuidance : '',
    options.executionMode ? projectDelegation(options.executionMode) : '',
    text,
  ].filter(Boolean)
  const finalPrompt = promptSections.join('\n\n')
  recordPerformance('prompt.final-prompt.assembled', {
    totalChars: finalPrompt.length,
    globalInstructionChars: globalInstructions.length,
    systemPromptChars: options.systemPrompt?.length ?? 0,
    userAndContextChars: text.length,
  })

  return dispatchPrompt(sessionId, finalPrompt, options)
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
      if (!closingSessions.has(root)) {
        if (kind === 'subagent_update' && typeof update.sessionId === 'string') {
          reportNativeWorker(root, update)
        } else if (kind === 'notice' && typeof update.title === 'string') {
          reportNativeNotice(root, update)
        } else if (rpc?.method === 'session/closed') {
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
  const earlyResponses = new Map<number, any>()
  let deadline: ReturnType<typeof setTimeout> | undefined
  let resolveCompletion!: (result: JCodePromptResult) => void
  const completion = new Promise<JCodePromptResult>((resolve) => {
    resolveCompletion = resolve
  })

  const finish = (result: JCodePromptResult) => {
    if (settled) return
    settled = true
    options.signal?.removeEventListener('abort', abort)
    if (deadline !== undefined) clearTimeout(deadline)
    if (registeredHandler && completionHandlers.get(sessionId) === registeredHandler) completionHandlers.delete(sessionId)
    resolveCompletion(result)
  }

  const interrupt = (error: string) => {
    if (settled) return
    if (dispatched) void stopSession(sessionId).catch(console.warn)
    finish({ text: '', error })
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
    registeredHandler = (rpc) => {
      if (!dispatched && rpc?.method !== 'session/closed') return
      if (rpc?.method === 'session/update') {
        const params = rpc.params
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
      } else if (rpc?.result?.stopReason) {
        const reason = rpc.result.stopReason
        const roster = useNativeRosters.getState()[sessionId]
        const unfinished = roster?.connected ? unfinishedWorkerCount(roster.workers) : 0
        const awaitDiagnostic = missingSwarmAwait
          ? 'JCode could not find a swarm await reference. Do not retry that ID. Check native worker messages for the actual reports; idle status does not confirm a deliverable.'
          : ''
        if (reason === 'end_turn' && unfinished > 0) {
          // Native coordinator ended without reconciling its live workers.
          // Do not start another prompt or silently report successful completion.
          reportNativeNotice(sessionId, {
            title: 'Incomplete native delegation',
            description: `${unfinished} worker(s) still active at coordinator completion. Output is partial; inspect the native roster before resuming.${awaitDiagnostic ? ' ' + awaitDiagnostic : ''}`,
            severity: 'warning',
          })
          finish({ text: '', error: `JCode ended with ${unfinished} unfinished worker(s). Output may be partial.`, unfinishedWorkers: unfinished })
        } else {
          if (missingSwarmAwait) {
            const observed = roster?.connected ? roster.workers.length : 0
            reportNativeNotice(sessionId, {
              title: 'Orbito: swarm await unavailable',
              description: awaitDiagnostic + (observed
                ? ` Latest connected roster: ${observed} observed worker(s), ${unfinished} active.`
                : ' No connected worker roster is available to reconcile.'),
              severity: 'warning',
            })
          }
          // A tool error does not imply that the coordinator failed to recover.
          // Conversely, end_turn describes transport completion, not receipt of
          // every requested worker report. Preserve the original tool result.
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
  await invoke('jcode_cancel', { sessionId });
}

// One native cancellation/close sequence per interrupted ACP process.
const stoppingSessions = new Map<string, Promise<void>>()
export function stopSession(sessionId: string): Promise<void> {
  const existing = stoppingSessions.get(sessionId)
  if (existing) return existing
  let timer: ReturnType<typeof setTimeout> | undefined
  const grace = new Promise<void>((resolve) => { timer = setTimeout(resolve, 2000) })
  const operation = Promise.race([abortSession(sessionId).catch(() => {}), grace])
    .finally(() => { if (timer !== undefined) clearTimeout(timer) })
    .then(() => deleteSession(sessionId))
    .finally(() => stoppingSessions.delete(sessionId))
  stoppingSessions.set(sessionId, operation)
  return operation
}

const closingSessions = new Map<string, Promise<void>>()
export function deleteSession(sessionId: string): Promise<void> {
  const existing = closingSessions.get(sessionId)
  if (existing) return existing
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

export async function sendMcpToolResponse(_sessionId: string, _requestId: string, _result: unknown, _error?: string) {}
export async function sendToolApproval(sessionId: string, requestId: string, decision: boolean) {
  await invoke('jcode_permission_response', {
    sessionId,
    requestId,
    approve: decision,
  })
}
export function installJCodeFetchInterceptor() {}
export function setServerConnection(_url: string, _token: string) {}
export async function syncRuntimeConfig(_config: unknown) {}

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
