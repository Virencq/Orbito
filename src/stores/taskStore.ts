import { endRunRoster, reportRunWorker } from '../utils/swarmRoster'
import { create } from 'zustand'
import type { ScheduledTask, TaskExecution, TaskSchedule, TaskDelivery, TaskAgentRuntime } from '../types/task'
import { nextScheduledRunAt } from '../types/task'
import type { KiloMessage } from '../types'
import * as JCode from '../utils/jcodeClient'
import { useAppStore } from './appStore'
import { readProjectInstructionFiles } from '../utils/projectInstructionFiles'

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
  removeTask: (id: string) => Promise<void>
  toggleTask: (id: string) => Promise<void>
  triggerRun: (id: string) => Promise<void>
  fetchOutput: (id: string) => Promise<TaskOutput[]>
  startProjectRun: (data: { projectId: string; name: string; goal: string; acceptanceCriteria?: string; workspaceDir?: string; swarmMode?: 'automatic' | 'swarm' }) => Promise<ScheduledTask>
  respondToProjectRun: (id: string, response: string) => Promise<void>
  approveProjectRunTool: (id: string, approved: boolean) => Promise<void>
}

function loadTasks(): ScheduledTask[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    const tasks: ScheduledTask[] = Array.isArray(parsed) ? parsed : []
    let recovered = false
    const recoveredAt = Date.now()
    const normalized = tasks.map((task) => {
      if (task.lastStatus !== 'running' && task.lastStatus !== 'waiting_for_approval') return task
      recovered = true
      return task.runUntilComplete
        ? { ...task, lastStatus: 'pending' as const, enabled: true, nextRunAt: recoveredAt + 5000, pendingToolApproval: undefined, lastError: 'Recovered after Orbito restarted; the project run will resume.' }
        : { ...task, lastStatus: 'failed' as const, lastError: task.lastError || 'Interrupted because Orbito closed before the task finished.', lastFinishedAt: recoveredAt }
    })
    if (recovered) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized))
      } catch {
        // Keep the recovered in-memory state even if storage is temporarily unavailable.
      }
    }
    return normalized
  } catch {
    return []
  }
}

function loadOutputs(): Record<string, TaskOutput[]> {
  try {
    const raw = localStorage.getItem(OUTPUT_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function save(tasks: ScheduledTask[], outputs: Record<string, TaskOutput[]>) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks))
  localStorage.setItem(OUTPUT_KEY, JSON.stringify(outputs))
}

function nextRun(task: ScheduledTask, from = Date.now()) {
  return nextScheduledRunAt(task.schedule, from)
}

function runtimePrompt(task: ScheduledTask, context: string[] = [], projectInstructions: string[] = []) {
  return [
    task.agentRuntime?.agentSystemPrompt,
    task.agentRuntime?.agentSkillsBlock,
    projectInstructions.length ? '## Project instruction files\n' + projectInstructions.join('\n\n') : '',
    task.runUntilComplete ? [
      '## Persistent project execution contract',
      'Continue working on this project goal across repeated execution cycles until its acceptance criteria are genuinely satisfied.',
      'Inspect the current repository/workspace state at the start of every cycle. Preserve completed work; do not redo it unnecessarily.',
      'Make concrete changes, run relevant tests or checks, and record what remains. Do not claim completion without evidence.',
      'Before the control line, emit ORBITO_PROJECT_PROGRESS: followed by one short factual summary of the current state.',
      'At the end of your response, emit exactly one control line: ORBITO_PROJECT_STATE: COMPLETE, ORBITO_PROJECT_STATE: CONTINUE, or ORBITO_PROJECT_STATE: BLOCKED.',
      'Use COMPLETE only when all acceptance criteria are implemented and verified. Use CONTINUE when work remains or verification is incomplete. Use BLOCKED only when a user decision, approval, missing credential, or unavailable dependency is required.',
      task.acceptanceCriteria ? 'Acceptance criteria: ' + task.acceptanceCriteria : 'Derive concrete acceptance criteria from the user goal. If the goal is materially ambiguous, use BLOCKED and ask one concise question.',
    ].join('\n') : '',
    context.length ? `## Previous scheduled task output\n${context.join('\n\n')}\n\nUse this only as task context; do not repeat it unless relevant.` : '',
    task.prompt,
  ].filter((part) => part?.trim()).join('\n\n')
}

async function executeTask(task: ScheduledTask, context: string[] = [], onApproval?: (request: any, sessionId: string) => void): Promise<string> {
  const instructionFiles = task.workspaceDir ? await readProjectInstructionFiles(task.workspaceDir) : []
  const projectInstructions = instructionFiles.map((file) => '### ' + file.name + '\n' + file.content)
  const session = await JCode.createSession(task.workspaceDir)
  let output = ''
  const unsubscribe = await JCode.subscribeStream(session.id, {
    onText: (_partId, delta) => { output += delta },
    onSubagent: task.runUntilComplete ? update => reportRunWorker(task.id, session.id, update) : undefined,
    onToolApproval: (request) => onApproval?.(request, session.id),
  })

  try {
    const result = await JCode.prompt(session.id, runtimePrompt(task, context, projectInstructions), {
      workspaceDir: task.workspaceDir,
      workspaceRoots: task.agentRuntime?.workspaceRoots,
      permissionMode: task.agentRuntime?.permissionMode,
      permissionRules: task.agentRuntime?.permissionRules,
      executionMode: task.swarmMode ?? 'automatic',
    })
    if (result.error) throw new Error(result.error)
    return output || result.text || ''
  } finally {
    unsubscribe()
    endRunRoster(task.id, session.id)
    activeProjectRunSessions.delete(task.id)
    await JCode.deleteSession(session.id).catch(() => {})
  }
}

function deliverToChat(task: ScheduledTask, content: string) {
  const store = useAppStore.getState()
  let sessionId = task.deliverSessionId
  if (!sessionId || !store.sessions.some((session) => session.id === sessionId)) {
    sessionId = store.createSession()
  }
  const now = Date.now()
  const messageId = `task-${task.id}-${now}`
  const message: KiloMessage = {
    info: { id: messageId, sessionID: sessionId, role: 'assistant', time: { created: now, completed: now } },
    parts: [{
      id: `${messageId}-text`,
      type: 'text',
      text: content,
      sessionID: sessionId,
      messageID: messageId,
      time: { created: now, completed: now },
    }],
  }
  store.addMessage(sessionId, message)
  return sessionId
}

export const useTaskStore = create<TaskState>()((set, get) => {
  const persist = (tasks: ScheduledTask[], outputs: Record<string, TaskOutput[]>) => {
    set({ tasks, outputs })
    save(tasks, outputs)
  }

  return {
    tasks: loadTasks(),
    outputs: loadOutputs(),
    loading: false,
    error: null,

    refresh: async () => {
      set({ loading: true, error: null })
      try {
        const tasks = loadTasks()
        const outputs = loadOutputs()
        set({ tasks, outputs, loading: false })
      } catch (error) {
        set({ error: error instanceof Error ? error.message : String(error), loading: false })
      }
    },

    tick: async () => {
      const tasks = get().tasks
      const now = Date.now()
      const due = tasks.filter((task) =>
        task.enabled &&
        task.nextRunAt !== null &&
        task.nextRunAt <= now &&
        task.lastStatus !== 'running'
      )
      for (const task of due) {
        await get().triggerRun(task.id)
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
      const now = Date.now()
      const task: ScheduledTask = {
        id: crypto.randomUUID(),
        name: data.name.trim() ? 'Project: ' + data.name.trim() : 'Project execution',
        prompt: data.goal.trim(),
        schedule: { kind: 'once', runAt: new Date(now).toISOString(), display: 'Project run until complete' },
        skills: [], projectId: data.projectId, runUntilComplete: true,
        acceptanceCriteria: data.acceptanceCriteria?.trim(), swarmMode: data.swarmMode ?? 'automatic', continuationAttempts: 0, maxContinuationAttempts: 1000,
        workspaceDir: data.workspaceDir, deliver: 'chat', enabled: true, nextRunAt: now,
        lastRunAt: null, lastStartedAt: null, lastFinishedAt: null, lastStatus: 'pending', createdAt: now,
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
      const tasks = get().tasks.map((item) => item.id === id ? { ...item, lastStatus: 'running' as const, pendingToolApproval: undefined, lastProgress: approved ? 'Tool action approved; execution resumed.' : 'Tool action denied; execution resumed without it.' } : item)
      persist(tasks, get().outputs)
      try {
        await JCode.sendToolApproval(sessionId, requestId, approved)
      } catch (error) {
        const restored = get().tasks.map((item) => item.id === id ? { ...item, lastStatus: 'waiting_for_approval' as const, pendingToolApproval: task.pendingToolApproval, lastProgress: 'Could not send the tool approval response.' } : item)
        persist(restored, get().outputs)
        throw error
      }
    },

    respondToProjectRun: async (id, response) => {
      const current = get().tasks.find((task) => task.id === id)
      if (!current?.runUntilComplete || !response.trim()) return
      const tasks = get().tasks.map((task) => task.id === id ? { ...task, prompt: task.prompt + '\\n\\nUser clarification:\\n' + response.trim(), lastStatus: 'pending' as const, enabled: true, nextRunAt: Date.now(), lastError: undefined, lastProgress: 'User clarification received; execution resumed.' } : task)
      persist(tasks, get().outputs)
      void get().triggerRun(id)
    },

    removeTask: async (id) => {
      const tasks = get().tasks.filter((task) => task.id !== id)
      const outputs = { ...get().outputs }
      delete outputs[id]
      persist(tasks, outputs)
    },

    toggleTask: async (id) => {
      const tasks = get().tasks.map((task) => {
        if (task.id !== id) return task
        const enabled = !task.enabled
        return {
          ...task,
          enabled,
          lastStatus: enabled ? (task.runUntilComplete ? 'pending' : task.lastStatus) : 'cancelled',
          continuationAttempts: enabled && task.runUntilComplete ? 0 : task.continuationAttempts,
          lastError: enabled ? undefined : task.lastError,
          lastProgress: enabled && task.runUntilComplete ? 'Project run resumed by user.' : task.lastProgress,
          nextRunAt: enabled ? (task.runUntilComplete ? Date.now() : nextRun(task, Date.now())) : null,
        }
      })
      persist(tasks, get().outputs)
    },

    triggerRun: async (id) => {
      const current = get().tasks.find((task) => task.id === id)
      if (!current || current.lastStatus === 'running') return

      const started = Date.now()
      let tasks = get().tasks.map((task) =>
        task.id === id
          ? { ...task, lastStatus: 'running' as const, lastStartedAt: started, lastTrigger: 'manual' as const, lastRunAt: started }
          : task
      )
      persist(tasks, get().outputs)

      try {
        if (current.deliver !== 'chat' && current.deliver !== 'silent') {
          throw new Error('External platform delivery is not connected to the JCode-only runtime yet. Use Chat or Silent delivery.')
        }
        const priorProjectWork = current.runUntilComplete ? (get().outputs[id] || []).slice(0, 5).reverse().map((output) => output.content) : []
        const linkedTaskWork = (current.contextFrom || []).flatMap((taskId) => get().outputs[taskId] || []).slice(0, 10).map((output) => output.content)
        const context = [...priorProjectWork, ...linkedTaskWork]
        const content = await executeTask(current, context, (request, sessionId) => {
          const requestId = String(request?.requestId ?? request?.id ?? request?.toolCallId ?? '')
          if (!requestId) return
          activeProjectRunSessions.set(id, sessionId)
          const toolName = String(request?.toolName ?? request?.name ?? 'Tool action')
          const waiting = get().tasks.map((task) => task.id === id ? { ...task, lastStatus: 'waiting_for_approval' as const, nextRunAt: null, pendingToolApproval: { requestId, toolName }, lastProgress: 'Approval required: ' + toolName } : task)
          persist(waiting, get().outputs)
        })
        const finished = Date.now()
        const storedContent = current.runUntilComplete && content.length > 30_000 ? content.slice(-30_000) : content
        const output: TaskOutput = { timestamp: new Date(finished).toISOString(), content: storedContent || '(JCode completed without text output.)' }
        const outputs = { ...get().outputs, [id]: [output, ...(get().outputs[id] || [])].slice(0, current.runUntilComplete ? 10 : 20) }

        tasks = get().tasks.map((task) => {
          if (task.id !== id) return task
          if (task.runUntilComplete) {
            const state = content.match(/ORBITO_PROJECT_STATE:\s*(COMPLETE|CONTINUE|BLOCKED)/i)?.[1]?.toUpperCase() || 'CONTINUE'
            const attempts = (task.continuationAttempts || 0) + 1
            const maxAttempts = task.maxContinuationAttempts ?? 100
            const exhausted = attempts >= maxAttempts && state !== 'COMPLETE' && state !== 'BLOCKED'
            const delayMs = Math.min(5 * 60_000, 15_000 * Math.pow(2, Math.min(attempts - 1, 5)))
            const note = content.match(/ORBITO_PROJECT_PROGRESS:\s*(.+)/i)?.[1]?.trim()
            if (!task.enabled) return { ...task, lastStatus: 'cancelled' as const, lastFinishedAt: finished, nextRunAt: null, enabled: false, lastProgress: 'Project run paused by user.' }
            if (state === 'COMPLETE') return { ...task, continuationAttempts: attempts, lastStatus: 'completed' as const, lastFinishedAt: finished, lastRunId: 'run-' + finished, nextRunAt: null, enabled: false, lastProgress: note || 'Acceptance criteria reported complete; see final output.' }
            if (state === 'BLOCKED') return { ...task, continuationAttempts: attempts, lastStatus: 'waiting_for_approval' as const, lastFinishedAt: finished, lastRunId: 'run-' + finished, nextRunAt: null, enabled: false, lastProgress: note || 'Waiting for user input or approval.' }
            if (exhausted) return { ...task, continuationAttempts: attempts, lastStatus: 'failed' as const, lastFinishedAt: finished, nextRunAt: null, enabled: false, lastError: 'Paused after ' + maxAttempts + ' continuation cycles. Resume the project run to continue.', lastProgress: note || 'Continuation limit reached.' }
            return { ...task, continuationAttempts: attempts, lastStatus: 'pending' as const, lastFinishedAt: finished, lastRunId: 'run-' + finished, nextRunAt: finished + delayMs, enabled: true, lastError: undefined, lastProgress: note || 'Work remains; another execution cycle is queued.' }
          }
          const repeatCompleted = (task.repeat?.completed || 0) + 1
          const reachedLimit = task.repeat?.times != null && repeatCompleted >= task.repeat.times
          const next = reachedLimit || task.schedule.kind === 'once' ? null : nextRun(task, finished)
          return { ...task, lastStatus: 'completed' as const, lastFinishedAt: finished, lastRunId: 'run-' + finished, nextRunAt: next, enabled: reachedLimit || task.schedule.kind === 'once' ? false : task.enabled, repeat: task.repeat ? { ...task.repeat, completed: repeatCompleted } : task.repeat }
        })

        const liveTask = tasks.find((task) => task.id === id)
        if (liveTask?.deliver === 'chat' && content && (!liveTask.runUntilComplete || liveTask.lastStatus === 'completed' || liveTask.lastStatus === 'waiting_for_approval')) {
          const displayContent = content.replace(/^ORBITO_PROJECT_(?:STATE|PROGRESS):.*$/gim, '').trim()
          const sessionId = deliverToChat(liveTask, displayContent || content)
          tasks = tasks.map((task) => task.id === id ? { ...task, deliverSessionId: sessionId } : task)
        }

        persist(tasks, outputs)
      } catch (error) {
        const finished = Date.now()
        tasks = get().tasks.map((task) => {
          if (task.id !== id) return task
          const message = error instanceof Error ? error.message : String(error)
          if (task.runUntilComplete) {
            if (!task.enabled) return { ...task, lastStatus: 'cancelled' as const, lastFinishedAt: finished, nextRunAt: null, enabled: false, lastProgress: 'Project run paused by user.' }
            const attempts = (task.continuationAttempts || 0) + 1
            const maxAttempts = task.maxContinuationAttempts ?? 100
            const exhausted = attempts >= maxAttempts
            const delayMs = Math.min(5 * 60_000, 15_000 * Math.pow(2, Math.min(attempts - 1, 5)))
            return { ...task, continuationAttempts: attempts, lastStatus: exhausted ? 'failed' as const : 'pending' as const, lastFinishedAt: finished, lastError: message, nextRunAt: exhausted ? null : finished + delayMs, enabled: !exhausted, lastProgress: exhausted ? 'Paused after repeated execution errors.' : 'Execution error; retry queued.' }
          }
          return { ...task, lastStatus: 'failed' as const, lastFinishedAt: finished, lastError: message, nextRunAt: task.schedule.kind === 'once' ? null : nextRun(task, finished) }
        })
        persist(tasks, get().outputs)
      }
    },

    fetchOutput: async (id) => get().outputs[id] || [],
  }
})
