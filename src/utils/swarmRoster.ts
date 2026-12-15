import { create } from 'zustand'
import type { ToolPart } from '../types'
import type { StreamHandlers } from './jcodeClient'

type WorkerUpdate = Parameters<NonNullable<StreamHandlers['onSubagent']>>[0]
type Snapshot = WorkerUpdate & { startedAt?: number }

// ACP sends partial changes even after a new prompt. Cache only observed fields,
// never use a historical snapshot as evidence that a worker is still available.
const sessions = new Map<string, Map<string, Snapshot>>()
export function forgetRoster(root: string) {
  sessions.delete(root)
}

export function workerPart(root: string, sessionID: string, messageID: string, update: WorkerUpdate): ToolPart {
  const roster = sessions.get(root) ?? new Map<string, Snapshot>()
  sessions.delete(root)
  sessions.set(root, roster)
  if (sessions.size > 64) sessions.delete(sessions.keys().next().value!)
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
      : stopReason === 'error' ? { status: 'error', error: 'Worker reported an error' }
      : stopReason === 'end_turn' ? { status: 'completed' } : { status: 'pending' },
  }
}

// Background cycles have no streaming chat message. Keep their updates out of
// persisted task history and remove the roster when the ACP session closes.
type RunRoster = { root: string; workers: ToolPart[] }
export const useRunRosters = create<Record<string, RunRoster>>(() => ({}))

export function reportRunWorker(taskId: string, root: string, update: WorkerUpdate) {
  const part = workerPart(root, taskId, root, update)
  const run = useRunRosters.getState()[taskId]
  const existing = run?.root === root ? run.workers : []
  const index = existing.findIndex(worker => worker.id === part.id)
  if (index !== -1) {
    const previous = existing[index]
    // These parts contain only scalar roster fields and a small status object.
    // Suppress identical snapshots before allocating a new array or notifying React.
    const before = previous.args as Record<string, unknown>
    const after = part.args as Record<string, unknown>
    if (previous.name === part.name &&
        previous.state.status === part.state.status &&
        Object.keys(after).every(key => before[key] === after[key])) return
  }
  const workers = existing.slice()
  if (index === -1) workers.push(part)
  else workers[index] = part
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
