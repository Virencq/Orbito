import { acquireWorkspace } from '../utils/workspaceLease'
import type { TokenUsage } from '../utils/tokenUsage'
import { conflict, history, outcome, policy, recover, useOperations } from '../utils/operations'
import { lead, prepareConnectors, projectContext, projectInstructions, protect, verify } from '../utils/projectOperations'
import { getDatabase, setSetting } from '../utils/database'
import { endRunRoster, reportRunWorker, unfinishedWorkerCount, useRunRosters } from '../utils/swarmRoster'
import { create } from 'zustand'
import type { ScheduledTask, TaskExecution, TaskSchedule, TaskDelivery, TaskAgentRuntime } from '../types/task'
import { nextScheduledRunAt } from '../types/task'
import type { KiloMessage } from '../types'
import * as JCode from '../utils/jcodeClient'
import { useAppStore } from './appStore'
import { readProjectInstructionFiles } from '../utils/projectInstructionFiles'

const active = new Map<string, ScheduledTask>()
const controllers = new Map<string, AbortController>()
let writes = Promise.resolve()
let restored = false
const STORAGE_KEY = 'cowork-scheduled-tasks-v1'
const OUTPUT_KEY = 'cowork-scheduled-task-outputs-v1'
const activeProjectRunSessions = new Map<string, string>()

type CreateTaskInput = {
  name: string
  prompt: string
  schedule: TaskSchedule
  skills?: string[]
  agentRuntime?: TaskAgentRuntime
  contextFrom?: string[]
  model?: string
  provider?: string
  workspaceDir?: string
  deliver?: TaskDelivery
  deliverSessionId?: string
  enabled?: boolean
  projectId?: string
  runUntilComplete?: boolean
  acceptanceCriteria?: string
  swarmMode?: 'automatic' | 'swarm'
}

type TaskOutput = {
  timestamp: string
  content: string
  file?: string
}

interface TaskState {
  tasks: ScheduledTask[]
  outputs: Record<string, TaskOutput[]>
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
  tick: () => Promise<void>
  createTask: (data: CreateTaskInput) => Promise<ScheduledTask | null>
  saveProjectLinks: (tasks: ScheduledTask[]) => void
  removeTask: (id: string) => Promise<void>
  toggleTask: (id: string) => Promise<void>
  triggerRun: (id: string, scheduled?: boolean) => Promise<void>
  accept: (id: string) => void
  fetchOutput: (id: string) => Promise<TaskOutput[]>
  startProjectRun: (data: {
    projectId: string
    name: string
    goal: string
    acceptanceCriteria?: string
    workspaceDir?: string
    swarmMode?: 'automatic' | 'swarm'
    agentRuntime?: TaskAgentRuntime
  }) => Promise<ScheduledTask>
  respondToProjectRun: (id: string, response: string) => Promise<void>
  approveProjectRunTool: (id: string, approved: boolean) => Promise<void>
}

function loadTasks(): ScheduledTask[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    const tasks: ScheduledTask[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.tasks) ? parsed.tasks : []
    const normalized = tasks.map((t) => recover(t, Date.now()))
    return normalized
  } catch {
    return []
  }
}

function loadOutputs(): Record<string, TaskOutput[]> {
  try {
    const snapshot = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    const raw = localStorage.getItem(OUTPUT_KEY)
    const parsed = snapshot && !Array.isArray(snapshot) ? snapshot.outputs : raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function save(tasks: ScheduledTask[], outputs: Record<string, TaskOutput[]>) {
  // One atomic storage value; legacy split keys remain readable for migration.
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ tasks, outputs }))
}

function nextRun(task: ScheduledTask, from = Date.now()) {
  return nextScheduledRunAt(task.schedule, from)
}

function runtimePrompt(task: ScheduledTask, context: string[] = [], instructionFiles: string[] = []) {
  const savedInstructions = projectInstructions(task.projectId)
  return [
    savedInstructions ? '## Project Instructions\n' + savedInstructions : '',
    projectContext(task.projectId, task.prompt),
    task.agentRuntime?.agentSystemPrompt,
    task.agentRuntime?.agentSkillsBlock,
    instructionFiles.length ? '## Project instruction files\n' + instructionFiles.join('\n\n') : '',
    task.runUntilComplete
      ? [
          '## Persistent project execution contract',
          'Continue working on this project goal across repeated execution cycles until its acceptance criteria are genuinely satisfied.',
          'Inspect the current repository/workspace state at the start of every cycle. Preserve completed work; do not redo it unnecessarily.',
          'Make concrete changes, run relevant tests or checks, and record what remains. Do not claim completion without evidence.',
          'Before the control line, emit ORBITO_PROJECT_PROGRESS: followed by one short factual summary of the current state.',
          'At the end of your response, emit exactly one control line: ORBITO_PROJECT_STATE: COMPLETE, ORBITO_PROJECT_STATE: CONTINUE, or ORBITO_PROJECT_STATE: BLOCKED.',
          'Use COMPLETE only when all acceptance criteria are implemented and verified. Use CONTINUE when work remains or verification is incomplete. Use BLOCKED only when a user decision, approval, missing credential, or unavailable dependency is required.',
          task.acceptanceCriteria
            ? 'Acceptance criteria: ' + task.acceptanceCriteria
            : 'Derive concrete acceptance criteria from the user goal. If the goal is materially ambiguous, use BLOCKED and ask one concise question.',
        ].join('\n')
      : '',
    context.length
      ? `## Previous scheduled task output\n${context.join('\n\n')}\n\nUse this only as task context; do not repeat it unless relevant.`
      : '',
    task.prompt,
  ]
    .filter((part) => part?.trim())
    .join('\n\n')
}

async function executeTask(
  task: ScheduledTask,
  controller: AbortController,
  usage: { tools: number; tokens: number | null; actual?: TokenUsage; partial?: string },
  context: string[] = [],
  onApproval?: (request: any, sessionId: string) => void,
): Promise<{ content: string; swarmBlocker?: string }> {
  await prepareConnectors(task)
  await protect(task.projectId, task.workspaceDir)
  controller.signal.throwIfAborted()
  const instructionFiles = task.workspaceDir ? await readProjectInstructionFiles(task.workspaceDir) : []
  const projectInstructions = instructionFiles.map((file) => '### ' + file.name + '\n' + file.content)
  const session = await JCode.createSession(task.workspaceDir)
  activeProjectRunSessions.set(task.id, session.id)
  // JCode.prompt owns cancellation once dispatched; before dispatch the signal
  // checks and finally cleanup are sufficient. Do not send duplicate ACP cancels.
  let output = ''
  const limit = policy(task.projectId).tools
  const calls = new Set<string>()
  const recordToolCall = (id: string) => {
    calls.add(id)
    usage.tools = calls.size
    if (usage.tools > limit) controller.abort(new Error('Tool budget exceeded'))
  }
  let unsubscribe = () => {}
  try {
    controller.signal.throwIfAborted()
    unsubscribe = await JCode.subscribeStream(session.id, {
      onUsage: (tokens) => {
        usage.tokens = Math.max(usage.tokens ?? 0, tokens)
        const cap = policy(task.projectId).contextTokens
        if (cap > 0 && tokens >= cap) controller.abort(new Error('Reported context limit reached'))
      },
      onToolCall: recordToolCall,
      // Some ACP clients report a result without a preceding tool_call event.
      // Count that operation once as well; failed calls may have side effects.
      onToolResult: recordToolCall,
      onText: (_partId, delta) => {
        output += delta
        usage.partial = output
      },
      onSubagent: (update) => reportRunWorker(task.id, session.id, update),
      onNotice: (notice) => {
        if (notice.description) output += (output ? '\n' : '') + `[${notice.title}] ${notice.description}`
      },
      onToolApproval: (request) => onApproval?.(request, session.id),
    })

    const result = await JCode.prompt(session.id, runtimePrompt(task, context, projectInstructions), {
      signal: controller.signal,
      guardNarration: true,
      workspaceDir: task.workspaceDir,
      workspaceRoots: task.agentRuntime?.workspaceRoots,
      permissionMode: task.agentRuntime?.permissionMode,
      permissionRules: task.agentRuntime?.permissionRules,
      executionMode: task.swarmMode ?? 'automatic',
    })
    usage.actual = result.tokens
    usage.partial = output || result.text
    controller.signal.throwIfAborted()
    // A premature coordinator end is a review blocker, not a retryable error.
    // Preserve its streamed report even if late workers have since gone idle.
    if (result.error && !result.unfinishedWorkers && !result.sessionUsable) throw new Error(result.error)
    const roster = useRunRosters.getState()[task.id]
    const workers = roster?.root === session.id ? roster.workers : []
    const unfinished = Math.max(result.unfinishedWorkers ?? 0, unfinishedWorkerCount(workers))
    if (unfinished === 0) {
      endRunRoster(task.id, session.id)
      activeProjectRunSessions.delete(task.id)
      await JCode.deleteSession(session.id).catch(() => {})
    }
    return {
      content: output || result.text || '',
      swarmBlocker: unfinished ? `JCode coordinator ended with ${unfinished} worker(s) still running or requiring action. Worker completion is unconfirmed. The session remains open for inspection.`
        : result.error ? `${result.error} Worker completion is unconfirmed. Review partial results before resuming.` : undefined,
    }
  } catch (error) {
    endRunRoster(task.id, session.id)
    activeProjectRunSessions.delete(task.id)
    await JCode.deleteSession(session.id).catch(() => {})
    throw error
  } finally {
    unsubscribe()
  }
}

async function deliverToChat(task: ScheduledTask, content: string) {
  const store = useAppStore.getState()
  let sessionId = task.deliverSessionId
  if (!sessionId || !store.sessions.some((session) => session.id === sessionId)) {
    sessionId = await store.createReportSession(task.name, task.projectId)
  }
  const now = Date.now()
  const messageId = `task-${task.id}-${now}`
  const message: KiloMessage = {
    info: { id: messageId, sessionID: sessionId, role: 'assistant', time: { created: now, completed: now } },
    parts: [
      {
        id: `${messageId}-text`,
        type: 'text',
        text: content,
        sessionID: sessionId,
        messageID: messageId,
        time: { created: now, completed: now },
      },
    ],
  }
  if (!(await store.addMessage(sessionId, message))) throw new Error('Could not persist scheduled report to chat.')
  return sessionId
}

export const useTaskStore = create<TaskState>()((set, get) => {
  const persist = (tasks: ScheduledTask[], outputs: Record<string, TaskOutput[]>) => {
    set({ tasks, outputs })
    try {
      save(tasks, outputs)
    } catch {
      set({ error: 'Local storage full. Check task persistence.' })
    }
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      const data = JSON.stringify({ tasks, outputs })
      writes = writes
        .then(() => setSetting(STORAGE_KEY, data))
        .catch((e) => {
          set({ error: String(e) })
        })
    }
  }

  return {
    tasks: loadTasks(),
    outputs: loadOutputs(),
    loading: false,
    error: null,

    // Zustand owns live tasks. Recovery is a one-time startup operation.
    refresh: async () => {
      if (restored || active.size) return
      restored = true
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && !localStorage.getItem(STORAGE_KEY)) {
        const db = await getDatabase()
        const rows = await db.select<{ value: string }[]>('SELECT value FROM app_settings WHERE key=?', [
          STORAGE_KEY,
        ])
        if (rows.length && !get().tasks.length && !active.size) {
          const saved = JSON.parse(rows[0].value)
          // Missing preferences may mean a reset. Never activate a restored schedule silently.
          persist(
            saved.tasks.map((t: ScheduledTask) => ({
              ...recover(t, Date.now()),
              enabled: false,
              nextRunAt: null,
            })),
            saved.outputs,
          )
          return
        }
      }
      if (!active.size) persist(get().tasks, get().outputs)
    },

    accept: (id) => {
      persist(
        get().tasks.map((t) =>
          t.id === id && t.reviewRequired && !active.has(id)
            ? {
                ...t,
                lastStatus: 'completed',
                reviewRequired: false,
                lastProgress: 'Accepted by user.',
                enabled: false,
                nextRunAt: null,
                lastError: undefined,
              }
            : t,
        ),
        get().outputs,
      )
    },

    tick: async () => {
      const tasks = get().tasks
      const now = Date.now()
      const due = tasks.filter(
        (task) =>
          task.enabled && task.nextRunAt !== null && task.nextRunAt <= now && task.lastStatus !== 'running',
      )
      if (useOperations.getState().paused) return
      for (const task of due.sort((a, b) => a.nextRunAt! - b.nextRunAt!)) {
        if (active.size >= useOperations.getState().parallel) break
        if ([...active.values()].some((other) => conflict(task, other))) continue
        void get()
          .triggerRun(task.id, true)
          .catch((error) => set({ error: String(error) }))
      }
    },

    createTask: async (data) => {
      const now = Date.now()
      const task: ScheduledTask = {
        id: crypto.randomUUID(),
        name: data.name.trim() || 'Scheduled task',
        prompt: data.prompt.trim(),
        schedule: data.schedule,
        skills: data.skills || [],
        projectId: data.projectId,
        swarmMode: data.swarmMode,
        agentRuntime: data.agentRuntime,
        contextFrom: data.contextFrom || [],
        model: data.model,
        provider: data.provider,
        workspaceDir: data.workspaceDir,
        deliver: data.deliver || 'chat',
        deliverSessionId: data.deliverSessionId,
        enabled: data.enabled ?? true,
        nextRunAt: nextScheduledRunAt(data.schedule, now),
        lastRunAt: null,
        lastStartedAt: null,
        lastFinishedAt: null,
        lastStatus: 'pending',
        createdAt: now,
      }
      persist([...get().tasks, task], get().outputs)
      return task
    },

    startProjectRun: async (data) => {
      const goal = data.goal.trim()
      if (!goal) throw new Error('A concrete project goal is required.')
      // Repeated submissions should not launch overlapping copies of the same job.
      const existing = get().tasks.find((task) => task.projectId === data.projectId &&
        task.runUntilComplete && task.prompt === goal &&
        (task.enabled || task.lastStatus === 'waiting_for_approval' || task.lastStatus === 'running') &&
        task.lastStatus !== 'completed' && task.lastStatus !== 'cancelled')
      if (existing) return existing
      const now = Date.now()
      const task: ScheduledTask = {
        id: crypto.randomUUID(),
        name: data.name.trim() ? 'Project: ' + data.name.trim() : 'Project execution',
        prompt: goal,
        schedule: { kind: 'once', runAt: new Date(now).toISOString(), display: 'Project run until complete' },
        skills: [],
        projectId: data.projectId,
        runUntilComplete: true,
        acceptanceCriteria: data.acceptanceCriteria?.trim(),
        swarmMode: data.swarmMode ?? 'automatic',
        continuationAttempts: 0,
        maxContinuationAttempts: policy(data.projectId).cycles,
        agentRuntime: data.agentRuntime ?? lead(data.projectId, data.workspaceDir),
        verification: { check: policy(data.projectId).check, contains: policy(data.projectId).contains },
        workspaceDir: data.workspaceDir,
        deliver: 'chat',
        enabled: true,
        nextRunAt: now,
        lastRunAt: null,
        lastStartedAt: null,
        lastFinishedAt: null,
        lastStatus: 'pending',
        createdAt: now,
      }
      persist([...get().tasks, task], get().outputs)
      void get().triggerRun(task.id)
      return task
    },

    approveProjectRunTool: async (id, approved) => {
      const task = get().tasks.find((item) => item.id === id)
      const sessionId = activeProjectRunSessions.get(id)
      const requestId = task?.pendingToolApproval?.requestId
      if (!task || !sessionId || !requestId) return
      const tasks = get().tasks.map((item) =>
        item.id === id
          ? {
              ...item,
              lastStatus: 'running' as const,
              pendingToolApproval: undefined,
              lastProgress: approved
                ? 'Tool action approved; execution resumed.'
                : 'Tool action denied; execution resumed without it.',
            }
          : item,
      )
      persist(tasks, get().outputs)
      try {
        await JCode.sendToolApproval(sessionId, requestId, approved)
      } catch (error) {
        const restored = get().tasks.map((item) =>
          item.id === id
            ? {
                ...item,
                lastStatus: 'waiting_for_approval' as const,
                pendingToolApproval: task.pendingToolApproval,
                lastProgress: 'Could not send the tool approval response.',
              }
            : item,
        )
        persist(restored, get().outputs)
        throw error
      }
    },

    respondToProjectRun: async (id, response) => {
      const current = get().tasks.find((task) => task.id === id)
      if (active.has(id) || !current?.runUntilComplete || !response.trim()) return
      const tasks = get().tasks.map((task) =>
        task.id === id
          ? {
              ...task,
              reviewRequired: false,
              prompt: task.prompt + '\n\nUser clarification:\n' + response.trim(),
              lastStatus: 'pending' as const,
              enabled: true,
              nextRunAt: Date.now(),
              lastError: undefined,
              lastProgress: 'User clarification received; execution resumed.',
            }
          : task,
      )
      persist(tasks, get().outputs)
      void get().triggerRun(id)
    },

    saveProjectLinks: tasks => {
      // A failed write must not move running state to a different project.
      localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks))
      persist(tasks, get().outputs)
    },

    removeTask: async (id) => {
      if (active.has(id)) {
        set({ error: 'Pause the running task before removing it.' })
        return
      }
      const tasks = get().tasks.filter((task) => task.id !== id)
      const outputs = { ...get().outputs }
      delete outputs[id]
      persist(tasks, outputs)
    },

    toggleTask: async (id) => {
      if (active.has(id) && controllers.get(id)?.signal.aborted) return
      if (active.has(id)) controllers.get(id)?.abort(new Error('Paused by user'))
      const tasks = get().tasks.map((task) => {
        if (task.id !== id) return task
        const enabled = !task.enabled
        return {
          ...task,
          enabled,
          lastStatus: enabled ? (task.runUntilComplete ? 'pending' : task.lastStatus) : 'cancelled',
          failures: 0,
          reviewRequired: false,
          pendingToolApproval: undefined,
          continuationAttempts: enabled && task.runUntilComplete ? 0 : task.continuationAttempts,
          lastError: enabled ? undefined : task.lastError,
          lastProgress: enabled && task.runUntilComplete ? 'Project run resumed by user.' : task.lastProgress,
          nextRunAt: enabled ? (task.runUntilComplete ? Date.now() : nextRun(task, Date.now())) : null,
        }
      })
      persist(tasks, get().outputs)
    },

    triggerRun: async (id, scheduled = false) => {
      const current = get().tasks.find((task) => task.id === id)
      if (
        !current ||
        current.reviewRequired ||
        current.lastStatus === 'running' ||
        current.pendingToolApproval ||
        active.has(id)
      )
        return
      const config = useOperations.getState()
      if (
        config.paused ||
        active.size >= config.parallel ||
        [...active.values()].some((t) => conflict(t, current))
      ) {
        set({
          error: config.paused
            ? 'Scheduler paused.'
            : 'Capacity or workspace busy. Due work will retry on the next tick.',
        })
        return
      }
      const releaseWorkspace = acquireWorkspace('scheduled', [current.workspaceDir ?? '', ...(current.agentRuntime?.workspaceRoots ?? []).map(root => root.path)], () => {
        const run = useRunRosters.getState()[id]
        return !!run && unfinishedWorkerCount(run.workers) > 0 && activeProjectRunSessions.has(id)
      })
      if (!releaseWorkspace) {
        set({ error: 'Workspace busy with a foreground prompt. Due work will retry on the next tick.' })
        return
      }
      set({ error: null })
      active.set(id, current)
      const controller = new AbortController()
      controllers.set(id, controller)
      const usage: { tools: number; tokens: number | null; actual?: TokenUsage; partial?: string } = { tools: 0, tokens: null }
      const timer = setTimeout(
        () => controller.abort(new Error('Time budget exceeded')),
        policy(current.projectId).minutes * 60000,
      )
      let report = ''

      const started = Date.now()
      let tasks = get().tasks.map((task) =>
        task.id === id
          ? {
              ...task,
              lastStatus: 'running' as const,
              lastError: undefined,
              reviewRequired: false,
              lastStartedAt: started,
              lastTrigger: scheduled ? ('scheduled' as const) : ('manual' as const),
              lastRunAt: started,
            }
          : task,
      )
      persist(tasks, get().outputs)

      try {
        if (current.deliver !== 'chat' && current.deliver !== 'silent') {
          throw new Error(
            'External platform delivery is not connected to the JCode-only runtime yet. Use Chat or Silent delivery.',
          )
        }
        if (controller.signal.aborted) controller.signal.throwIfAborted()
        const priorProjectWork = current.runUntilComplete
          ? (get().outputs[id] || [])
              .slice(0, 5)
              .reverse()
              .map((output) => output.content)
          : []
        const linkedTaskWork = (current.contextFrom || [])
          .flatMap((taskId) => get().outputs[taskId] || [])
          .slice(0, 10)
          .map((output) => output.content)
        const context = [
          current.lastProgress || '',
          ...priorProjectWork.map((t) => outcome(t).progress || t.slice(-1200)),
          ...linkedTaskWork.map((t) => t.slice(-2000)),
        ].filter(Boolean)
        const execution = await executeTask(current, controller, usage, context, (request, sessionId) => {
          if (controller.signal.aborted) return
          const requestId = String(request?.requestId ?? request?.id ?? request?.toolCallId ?? '')
          if (!requestId) return
          activeProjectRunSessions.set(id, sessionId)
          const toolName = String(request?.toolName ?? request?.name ?? 'Tool action')
          const waiting = get().tasks.map((task) =>
            task.id === id
              ? {
                  ...task,
                  lastStatus: 'waiting_for_approval' as const,
                  nextRunAt: null,
                  pendingToolApproval: { requestId, toolName },
                  lastProgress: 'Approval required: ' + toolName,
                }
              : task,
          )
          persist(waiting, get().outputs)
        })
        const content = execution.swarmBlocker
          ? [execution.content, execution.swarmBlocker].filter(Boolean).join('\n\n')
          : execution.content
        report = content
        const result = outcome(content)
        const review = execution.swarmBlocker || (current.runUntilComplete && result.state === 'COMPLETE' ? await verify(current) : '')
        controller.signal.throwIfAborted()
        const finished = Date.now()
        const storedContent =
          current.runUntilComplete && content.length > 30_000 ? content.slice(-30_000) : content
        const output: TaskOutput = {
          timestamp: new Date(finished).toISOString(),
          content: storedContent || '(JCode completed without text output.)',
        }
        const outputs = {
          ...get().outputs,
          [id]: [output, ...(get().outputs[id] || [])].slice(0, current.runUntilComplete ? 10 : 20),
        }

        tasks = get().tasks.map((task) => {
          if (task.id !== id) return task
          if (execution.swarmBlocker && task.enabled) return {
            ...task,
            reviewRequired: false,
            lastStatus: 'waiting_for_approval' as const,
            lastFinishedAt: finished,
            enabled: false,
            nextRunAt: null,
            lastProgress: execution.swarmBlocker,
            pendingToolApproval: undefined,
          }
          if (task.runUntilComplete) {
            const state = result.state
            if (!task.enabled)
              return { ...task, lastStatus: 'cancelled' as const, enabled: false, nextRunAt: null }
            if (review || state === 'INVALID')
              return {
                ...task,
                reviewRequired: !!review,
                lastStatus: 'waiting_for_approval' as const,
                lastFinishedAt: finished,
                enabled: false,
                nextRunAt: null,
                lastProgress: review || 'Missing or conflicting final status. Review before resuming.',
              }
            const attempts = (task.continuationAttempts || 0) + 1
            const maxAttempts = task.maxContinuationAttempts ?? 100
            const exhausted = attempts >= maxAttempts && state !== 'COMPLETE' && state !== 'BLOCKED'
            const delayMs = Math.min(5 * 60_000, 15_000 * Math.pow(2, Math.min(attempts - 1, 5)))
            const note = result.progress
            if (!task.enabled)
              return {
                ...task,
                lastStatus: 'cancelled' as const,
                lastFinishedAt: finished,
                nextRunAt: null,
                enabled: false,
                lastProgress: 'Project run paused by user.',
              }
            if (state === 'COMPLETE')
              return {
                ...task,
                continuationAttempts: attempts,
                lastStatus: 'completed' as const,
                lastFinishedAt: finished,
                lastRunId: 'run-' + finished,
                nextRunAt: null,
                enabled: false,
                lastProgress: 'File check passed: ' + task.verification?.check + ' — ' + (note || ''),
              }
            if (state === 'BLOCKED')
              return {
                ...task,
                continuationAttempts: attempts,
                lastStatus: 'waiting_for_approval' as const,
                lastFinishedAt: finished,
                lastRunId: 'run-' + finished,
                nextRunAt: null,
                enabled: false,
                lastProgress: note || 'Waiting for user input or approval.',
              }
            if (exhausted)
              return {
                ...task,
                continuationAttempts: attempts,
                lastStatus: 'failed' as const,
                lastFinishedAt: finished,
                nextRunAt: null,
                enabled: false,
                lastError:
                  'Paused after ' + maxAttempts + ' continuation cycles. Resume the project run to continue.',
                lastProgress: note || 'Continuation limit reached.',
              }
            return {
              ...task,
              continuationAttempts: attempts,
              lastStatus: 'pending' as const,
              lastFinishedAt: finished,
              lastRunId: 'run-' + finished,
              nextRunAt: finished + delayMs,
              enabled: true,
              lastError: undefined,
              failures: 0,
              lastProgress: note || 'Work remains; another execution cycle is queued.',
            }
          }
          const repeatCompleted = (task.repeat?.completed || 0) + 1
          const reachedLimit = task.repeat?.times != null && repeatCompleted >= task.repeat.times
          const next = reachedLimit || task.schedule.kind === 'once' ? null : nextRun(task, finished)
          return {
            ...task,
            lastStatus: 'completed' as const,
            lastFinishedAt: finished,
            lastRunId: 'run-' + finished,
            nextRunAt: next,
            enabled: reachedLimit || task.schedule.kind === 'once' ? false : task.enabled,
            repeat: task.repeat ? { ...task.repeat, completed: repeatCompleted } : task.repeat,
          }
        })

        persist(tasks, outputs)
        const liveTask = tasks.find((task) => task.id === id)
        if (
          liveTask?.deliver === 'chat' &&
          content &&
          (!liveTask.runUntilComplete ||
            liveTask.lastStatus === 'completed' ||
            liveTask.lastStatus === 'waiting_for_approval')
        ) {
          const displayContent = content.replace(/^ORBITO_PROJECT_(?:STATE|PROGRESS):.*$/gim, '').trim()
          try {
            const sessionId = await deliverToChat(liveTask, displayContent || content)
            persist(
              get().tasks.map((t) =>
                t.id === id ? { ...t, deliverSessionId: sessionId, deliveryError: undefined } : t,
              ),
              get().outputs,
            )
          } catch (error) {
            // Delivery failure must never cause an already executed job to run twice.
            persist(
              get().tasks.map((t) => (t.id === id ? { ...t, deliveryError: String(error) } : t)),
              get().outputs,
            )
          }
        }
        if (current.projectId && result.progress && liveTask?.lastStatus === 'completed') {
          try {
            useOperations.getState().remember(current.projectId, 'run:' + id, result.progress)
          } catch {
            set({ error: 'Could not save run memory.' })
          }
        }
      } catch (error) {
        const finished = Date.now()
        tasks = get().tasks.map((task) => {
          if (task.id !== id) return task
          const message = String(controller.signal.aborted ? controller.signal.reason : error)
          report = [usage.partial, message].filter(Boolean).join('\n\n')
          task = { ...task, pendingToolApproval: undefined, failures: (task.failures ?? 0) + 1 }
          if (controller.signal.aborted)
            return {
              ...task,
              lastStatus: task.enabled ? ('failed' as const) : ('cancelled' as const),
              enabled: false,
              nextRunAt: null,
              lastError: message,
              lastFinishedAt: finished,
            }
          if (task.runUntilComplete) {
            if (!task.enabled)
              return {
                ...task,
                lastStatus: 'cancelled' as const,
                lastFinishedAt: finished,
                nextRunAt: null,
                enabled: false,
                lastProgress: 'Project run paused by user.',
              }
            const attempts = (task.continuationAttempts || 0) + 1
            const maxAttempts = task.maxContinuationAttempts ?? 100
            const exhausted =
              attempts >= maxAttempts || (task.failures ?? 0) > policy(task.projectId).retries || usage.tools > 0
            const delayMs = Math.min(5 * 60_000, 15_000 * Math.pow(2, Math.min(attempts - 1, 5)))
            return {
              ...task,
              continuationAttempts: attempts,
              lastStatus: exhausted ? ('failed' as const) : ('pending' as const),
              lastFinishedAt: finished,
              lastError: message,
              nextRunAt: exhausted ? null : finished + delayMs,
              enabled: !exhausted,
              lastProgress: exhausted
                ? 'Paused after repeated execution errors.'
                : 'Execution error; retry queued.',
            }
          }
          return {
            ...task,
            lastStatus: 'failed' as const,
            lastFinishedAt: finished,
            lastError: message,
            nextRunAt: task.schedule.kind === 'once' ? null : nextRun(task, finished),
          }
        })
        const outputs = usage.partial ? {
          ...get().outputs,
          [id]: [{ timestamp: new Date(finished).toISOString(), content: 'Interrupted or failed run — partial output:\n' + report }, ...(get().outputs[id] || [])].slice(0, 20),
        } : get().outputs
        persist(tasks, outputs)
      } finally {
        releaseWorkspace()
        clearTimeout(timer)
        controllers.delete(id)
        active.delete(id)
        const task = get().tasks.find((t) => t.id === id)
        if (task) {
          if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window)
            void history(task, report + '\n\nNative usage: input ' + (usage.actual?.input ?? 'unavailable') + ', output ' + (usage.actual?.output ?? 'unavailable') + '.', Date.now() - started, usage.tools, usage.tokens).catch((e) =>
              set({ error: String(e) }),
            )
          if (
            useOperations.getState().alerts &&
            typeof Notification !== 'undefined' &&
            Notification.permission === 'granted' &&
            task.lastStatus !== 'pending'
          )
            new Notification('Orbito · ' + task.lastStatus, { body: task.name })
        }
      }
    },

    fetchOutput: async (id) => get().outputs[id] || [],
  }
})
