import { create } from 'zustand'
import type { ToolPart } from '../types'
import type { StreamHandlers } from './jcodeClient'

type WorkerUpdate = Parameters<NonNullable<StreamHandlers['onSubagent']>>[0]
type Snapshot = WorkerUpdate & { startedAt?: number }
type Notice = Parameters<NonNullable<StreamHandlers['onNotice']>>[0]

// ACP sends partial changes even after a new prompt. Cache only observed fields,
// never use a historical snapshot as evidence that a worker is still available.
const MAX_ROOTS = 64
const sessions = new Map<string, Map<string, Snapshot>>()
export function forgetRoster(root: string) {
  for (const key of Array.from(sessions.keys())) {
    if (key === root || key.startsWith(`${root}::`)) sessions.delete(key)
  }
  const current = useNativeRosters.getState()
  if (current[root]) {
    const remaining = { ...current }
    delete remaining[root]
    useNativeRosters.setState(remaining, true)
  }
}

export function workerPart(root: string, sessionID: string, messageID: string, update: WorkerUpdate): ToolPart {
  const key = `${root}::${sessionID}`
  const roster = sessions.get(key) ?? new Map<string, Snapshot>()
  sessions.delete(key)
  sessions.set(key, roster)
  if (sessions.size > MAX_ROOTS * 2) sessions.delete(sessions.keys().next().value!)
  const previous = roster.get(update.sessionId)
  // Omitted fields are unchanged, explicit null clears a label. State replaces
  // the full prior state so a reactivated worker loses its old stop reason.
  const next: Snapshot = { ...previous, ...update }
  const rosterState = next.state?.state ?? 'unknown'
  const stopReason = next.state?.stopReason
  if (rosterState === 'running' && previous?.state?.state !== 'running') next.startedAt = Date.now()
  roster.set(update.sessionId, next)
  const id = 'swarm-worker-' + messageID + '-' + update.sessionId
  return {
    id, type: 'tool', name: next.title || 'JCode worker', tool: 'swarm_worker', callID: id,
    sessionID, messageID,
    args: { workerId: update.sessionId, name: next.title, description: next.description,
      rosterState, stopReason, startedAt: next.startedAt },
    state: rosterState === 'running' ? { status: 'running' }
      : stopReason === 'error' || stopReason === 'refusal' ? { status: 'error', error: next.description || `Worker stopped (${stopReason})` }
      : stopReason === 'cancelled' ? { status: 'error', error: 'Worker was cancelled' }
      : stopReason === 'max_tokens' ? { status: 'error', error: 'Worker reached its token limit. Output may be partial.' }
      : stopReason === 'end_turn' ? { status: 'completed' }
      : { status: 'pending' },
  }
}

// Native ACP roster belongs to the process, not the assistant message. JCode
// can send changed worker state and reports during its idle drain between turns.
// This is a bounded, in-memory projection, not a worker manager or polling loop.
type NativeRoster = { connected: boolean; workers: ToolPart[]; notices: ToolPart[] }
export const useNativeRosters = create<Record<string, NativeRoster>>(() => ({}))

function sameWorker(before: ToolPart, after: ToolPart): boolean {
  const previous = before.args as Record<string, unknown>
  const next = after.args as Record<string, unknown>
  return before.name === after.name && before.state.status === after.state.status &&
    Object.keys(next).every(key => previous[key] === next[key])
}

function replaceWorker(existing: ToolPart[], part: ToolPart): ToolPart[] {
  const index = existing.findIndex(worker => worker.id === part.id)
  if (index === -1) return [...existing, part]
  if (sameWorker(existing[index], part)) return existing
  const workers = existing.slice()
  workers[index] = part
  return workers
}

function updateNativeRoster(root: string, change: (previous: NativeRoster) => NativeRoster) {
  const state = useNativeRosters.getState()
  const previous = state[root] ?? { connected: true, workers: [], notices: [] }
  const next = change(previous)
  if (next === previous) return
  const { [root]: _, ...remaining } = state
  const updated = { ...remaining, [root]: next }
  if (Object.keys(updated).length > MAX_ROOTS) delete updated[Object.keys(updated)[0]]
  useNativeRosters.setState(updated, true)
}

export function reportNativeWorker(root: string, update: WorkerUpdate) {
  const part = workerPart(root, root, root, update)
  updateNativeRoster(root, previous => {
    const workers = replaceWorker(previous.workers, part)
    return workers === previous.workers ? previous : { ...previous, workers }
  })
}

let noticeSequence = 0
export function reportNativeNotice(root: string, notice: Notice) {
  updateNativeRoster(root, previous => {
    const last = previous.notices[previous.notices.length - 1]
    const body = notice.description || ''
    const description = body.length > 32_000 ? body.slice(0, 32_000) + '\n[Runtime notice truncated]' : body
    if (last?.name === notice.title && last.result === description &&
        (last.args as { severity?: string })?.severity === notice.severity) return previous
    const id = 'native-notice-' + (++noticeSequence)
    const part: ToolPart = {
      id, type: 'tool', name: notice.title, tool: 'jcode_notice', callID: id,
      args: { severity: notice.severity }, result: description,
      state: notice.severity === 'error' ? { status: 'error', error: description || notice.title }
        : { status: 'completed', output: description },
      sessionID: root, messageID: root,
    }
    return { ...previous, notices: [...previous.notices.slice(-31), part] }
  })
}

export function markNativeRosterClosed(root: string, reason?: string) {
  // Retain the final observed snapshot, but never pretend a running worker
  // remained live or completed successfully after its ACP connection was lost.
  for (const key of Array.from(sessions.keys())) {
    if (key === root || key.startsWith(`${root}::`)) sessions.delete(key)
  }
  if (!useNativeRosters.getState()[root]) return
  if (reason) reportNativeNotice(root, { title: 'JCode connection closed', description: reason, severity: 'warning' })
  updateNativeRoster(root, previous => previous.connected ? { ...previous, connected: false } : previous)
}

export function unfinishedWorkerCount(workers: ToolPart[]): number {
  return workers.filter(worker => worker.state.status === 'running' ||
    (worker.args as { rosterState?: string })?.rosterState === 'requires_action').length
}

export function hasActiveNativeWorkers(roster: NativeRoster | undefined): boolean {
  return !!roster?.connected && unfinishedWorkerCount(roster.workers) > 0
}

// Background cycles have no streaming chat message. Keep their updates out of
// persisted task history and remove the roster when the ACP session closes.
type RunRoster = { root: string; workers: ToolPart[] }
export const useRunRosters = create<Record<string, RunRoster>>(() => ({}))

export function reportRunWorker(taskId: string, root: string, update: WorkerUpdate) {
  const part = workerPart(root, taskId, root, update)
  const run = useRunRosters.getState()[taskId]
  const existing = run?.root === root ? run.workers : []
  const workers = replaceWorker(existing, part)
  if (workers === existing) return
  useRunRosters.setState({ [taskId]: { root, workers } })
}

export function endRunRoster(taskId: string, root: string) {
  forgetRoster(root)
  const runs = useRunRosters.getState()
  if (runs[taskId]?.root !== root) return
  const remaining = { ...runs }
  delete remaining[taskId]
  useRunRosters.setState(remaining, true)
}
