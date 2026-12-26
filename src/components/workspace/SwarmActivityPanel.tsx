import { useRunRosters } from '../../utils/swarmRoster'
import { useState, useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ScheduledTask } from '../../types/task'
import type { ToolPart } from '../../types'

/** Identify actual ACP roster events without counting delegation requests. */
export function isNativeSubagent(part: ToolPart): boolean {
  return part.tool === 'swarm_worker' && !isSwarmSpawnAttempt(part)
}

/** A spawn request is not a worker; only a roster event confirms worker identity. */
export function isSwarmSpawnAttempt(part: ToolPart): boolean {
  const name = (part.tool || part.name || '').toLowerCase()
  const title = (part.name || '').toLowerCase()
  const args = part.args as { action?: unknown } | undefined
  if (['subagent', 'run_subagent', 'spawn_agent', 'delegate_task', 'delegate_parallel'].includes(name) || title === 'run subagent') return true
  if (name.includes('spawn_agent') || name.includes('delegate_')) return true
  const action = typeof args?.action === 'string' ? args.action.toLowerCase() : undefined
  return (name === 'swarm' || name.endsWith('__swarm') || name === 'coordinating agents' || title === 'coordinating agents') && action === 'spawn'
}

interface SwarmActivityPanelProps {
  tasks: ScheduledTask[]
  /** Real foreground ACP chat activity; not a claim that child agents exist. */
  liveChat?: boolean
  /** Session-level native connection may remain live between coordinator turns. */
  chatRosterLive?: boolean
  workers?: ToolPart[]
  attempts?: ToolPart[]
  notices?: ToolPart[]
  hasPreviousTurn?: boolean
}

function statusLabel(status: ScheduledTask['lastStatus']): string {
  switch (status) {
    case 'running': return 'Running'
    case 'pending': return 'Queued'
    case 'waiting_for_approval': return 'Needs approval'
    case 'completed': return 'Completed'
    case 'failed': return 'Failed'
    case 'cancelled': return 'Stopped'
  }
}

/** Lightweight project-run topology. It only renders workers represented by real task records. */
export function SwarmActivityPanel({ tasks, liveChat = false, chatRosterLive = liveChat, workers: chatWorkers = [], attempts = [], notices = [], hasPreviousTurn = false }: SwarmActivityPanelProps) {
  const background = useRunRosters(useShallow(rosters => tasks.flatMap(task => rosters[task.id]?.workers ?? [])))
  const backgroundSet = new Set(background)
  const workers = [...chatWorkers, ...background]
  const isLive = (worker: ToolPart) => backgroundSet.has(worker) || chatRosterLive
  const active = tasks.filter((task) => task.lastStatus === 'running')
  const queued = tasks.filter((task) => task.lastStatus === 'pending')
  const attention = tasks.filter((task) => task.lastStatus === 'waiting_for_approval' || task.lastStatus === 'failed')
  const delegationSummary = workers.length ? '' : attempts.length ? 'Delegation requested; no native worker identity reported.' : hasPreviousTurn && !liveChat ? 'No native spawn request or worker event recorded for the last reply.' : liveChat ? 'Awaiting native delegation events.' : ''
  const failedAttempts = attempts.filter((attempt) => attempt.state.status === 'error')
  const hasActivity = tasks.length > 0 || liveChat || workers.length > 0 || attempts.length > 0 || notices.length > 0
  const needsAction = workers.filter((worker) => worker.state.status === 'error' ||
    (worker.args as { rosterState?: string })?.rosterState === 'requires_action')
  const runningWorkers = workers.filter(worker => worker.state.status === 'running' && isLive(worker))
  const isActive = liveChat || active.length > 0 || runningWorkers.length > 0
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!runningWorkers.length) return
    let timer: number | undefined
    const syncVisibility = () => {
      if (timer !== undefined) window.clearInterval(timer)
      timer = undefined
      if (document.hidden) return
      setNow(Date.now())
      timer = window.setInterval(() => setNow(Date.now()), 5000)
    }
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
    return () => {
      if (timer !== undefined) window.clearInterval(timer)
      document.removeEventListener('visibilitychange', syncVisibility)
    }
  }, [runningWorkers.length])

  if (!hasActivity) return (
    <section className="border-b border-border px-4 py-3" aria-label="Swarm activity">
      <h2 className="text-base font-semibold text-text">Swarm activity</h2>
      <p className="mt-1 text-xs text-text-secondary">{delegationSummary || 'Waiting for a project task.'}</p>
    </section>
  )

  return (
    <section className="border-b border-border px-3 py-3" aria-label="Swarm activity">
      <div className="mb-3 flex flex-wrap gap-1 items-center justify-between">
        <h2 className="text-base font-semibold text-text">Swarm activity</h2>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs ${isActive ? 'border-cyan-400/20 text-cyan-700 dark:text-cyan-300' : 'border-[#3b3b36] text-text-secondary'}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${isActive ? 'bg-cyan-400 motion-safe:animate-pulse' : 'bg-[#77756e]'}`} />
          {needsAction.length ? 'Needs attention' : failedAttempts.length && !workers.length ? 'Spawn failed' : runningWorkers.length ? 'Running' : isActive ? 'Active' : 'Idle'}
        </span>
      </div>

      <div className="relative overflow-hidden rounded-xl border border-border bg-surface-secondary p-2.5">
        <div className="relative flex flex-wrap items-center gap-2.5 pb-2">
          <div className={`relative z-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border ${isActive ? 'border-cyan-300/60 shadow-[0_0_18px_rgba(34,211,238,.16)]' : 'border-[#465257]'} bg-[#1d292d]`}>
            <span className={`absolute inset-1 rounded-full border border-cyan-300/20 ${isActive ? 'motion-safe:animate-pulse' : ''}`} />
            <span className="text-xs font-semibold tracking-widest text-text">OR</span>
          </div>
          <div className="min-w-0 flex-1 basis-28">
            <div className="text-sm font-semibold text-text">Project coordinator</div>
            <div className="text-xs text-text-secondary">{liveChat ? 'Processing project request' : 'JCode swarm runtime'}</div>
          </div>
          <span className="text-xs text-text-secondary tabular-nums">{runningWorkers.length}/{workers.length} live</span>
        </div>

        <div className="ml-4 border-l border-cyan-500/25 pl-3 space-y-1.5">
            {attempts.length > 0 && <details className="space-y-1">
              <summary className={`cursor-pointer text-xs ${failedAttempts.length ? 'text-red-500' : 'text-text-secondary'}`}>{attempts.length} spawn request{attempts.length === 1 ? '' : 's'} · {failedAttempts.length} failed</summary>
              {attempts.slice(-8).map((attempt) => {
                const args = attempt.args as { label?: string } | undefined
                const status = attempt.state.status
                const detail = status === 'error' ? attempt.state.error : status === 'completed' ? attempt.state.output : undefined
                return <details key={attempt.id} className="rounded-md border border-white/[0.08] px-2 py-1.5 text-xs">
                  <summary className={`cursor-pointer ${status === 'error' ? 'text-red-300' : 'text-text-secondary'}`}>{args?.label || 'Swarm spawn'} · {status === 'completed' ? 'Request completed' : status === 'error' ? 'Failed' : status === 'running' ? 'Spawning' : 'Queued'}</summary>
                  {detail && <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap break-words text-text-secondary">{detail}</pre>}
                </details>
              })}
              {!workers.length && <div className="text-xs text-text-secondary">{failedAttempts.length === attempts.length ? 'No worker confirmed: spawn requests failed.' : 'No worker confirmed by JCode.'}</div>}
            </details>}
            {workers.map((worker) => {
              const live = isLive(worker)
              const args = worker.args as { workerId?: string; name?: string; description?: string; run_in_background?: boolean; rosterState?: string; stopReason?: string; startedAt?: number } | undefined
              const running = worker.state.status === 'running'
              const queued = worker.state.status === 'pending'
              const failed = worker.state.status === 'error'
              const submitted = worker.state.status === 'completed' && args?.run_in_background
              const label = args?.stopReason === 'cancelled' ? 'Stopped' : args?.rosterState === 'requires_action' ? 'Needs action' : running ? (live ? 'Running' : 'Last seen running') : failed ? 'Failed' : args?.rosterState === 'idle' && !args.stopReason ? 'Idle' : args?.rosterState === 'unknown' ? 'Unknown' : queued ? 'Queued' : submitted ? 'Dispatched' : 'Completed'
              return <div key={worker.id} title={args?.workerId} className="relative flex flex-wrap items-center gap-2 rounded-md px-1 py-1.5 before:absolute before:-left-3 before:top-1/2 before:h-px before:w-3 before:bg-cyan-500/30">
                <span className={`h-6 w-6 shrink-0 grid place-items-center rounded-full border ${running ? 'border-cyan-300/50 bg-cyan-300/10' : 'border-[#465257]'}`}><span className={`h-2 w-2 rounded-full ${running && live ? 'bg-cyan-300 motion-safe:animate-pulse' : failed ? 'bg-red-400' : queued || submitted ? 'bg-[#78858a]' : 'bg-emerald-400'}`}/></span>
                <span className="min-w-0 flex-1 basis-24"><span className="block truncate text-sm font-medium text-text">{args?.name || worker.name || 'JCode subagent'}</span><span className="block truncate text-xs text-text-secondary">{typeof worker.result === 'string' ? worker.result : args?.description || 'Delegated task'}</span></span>
                <span className="text-xs text-text-secondary">{label}{running && live && args?.startedAt ? ' · ' + Math.max(0, Math.floor((now - args.startedAt) / 1000)) + 's' : ''}</span>
              </div>
            })}
            {notices.length > 0 && <details className="rounded-md px-1 py-1 text-xs text-text-secondary">
              <summary className="cursor-pointer">{notices.length} runtime update{notices.length === 1 ? '' : 's'}</summary>
              <div className="mt-1 space-y-1 max-h-40 overflow-auto">{notices.slice(-12).map((notice) => <details key={notice.id} className="border-b border-border py-1">
                <summary className="cursor-pointer text-text">{notice.name}</summary>
                <div className="mt-1 whitespace-pre-wrap break-words">{typeof notice.result === 'string' ? notice.result : ''}</div>
              </details>)}</div>
            </details>}
            {tasks.slice(0, 5).map((task) => {
              const running = task.lastStatus === 'running'
              const waiting = task.lastStatus === 'waiting_for_approval'
              const failed = task.lastStatus === 'failed'
              return (
                <div key={task.id} className="relative flex flex-wrap items-center gap-2 rounded-lg border border-white/[0.06] bg-white/[0.025] px-2.5 py-2">
                  <span className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full border ${running ? 'border-cyan-300/50 bg-cyan-300/10' : waiting || failed ? 'border-amber-300/30 bg-amber-300/5' : 'border-[#465257] bg-[#22292b]'}`}>
                    <span className={`h-2 w-2 rounded-full ${running ? 'bg-cyan-300 motion-safe:animate-pulse' : waiting ? 'bg-amber-300' : failed ? 'bg-red-400' : task.lastStatus === 'completed' ? 'bg-emerald-400' : 'bg-[#78858a]'}`} />
                  </span>
                  <span className="min-w-0 flex-1 basis-24">
                    <span className="block truncate text-sm font-medium text-text">{task.agentRuntime?.agentName || 'Project run'}</span>
                    <span className="block truncate text-xs text-text-secondary">{task.lastProgress || task.name}</span>
                  </span>
                  <span className={`shrink-0 text-xs ${running ? 'text-cyan-700 dark:text-cyan-300' : waiting || failed ? 'text-amber-300' : 'text-text-secondary'}`}>{statusLabel(task.lastStatus)}</span>
                </div>
              )
            })}
            {tasks.length > 5 && <div className="text-center text-xs text-text-secondary">+{tasks.length - 5} more project runs</div>}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
        <span>{workers.length} worker{workers.length === 1 ? '' : 's'} · {runningWorkers.length} live</span>
        <span>{active.length} background runs</span>
        <span>{queued.length} queued</span>
        <span>{attention.length + failedAttempts.length + needsAction.length} needs attention</span>
      </div>
      {delegationSummary && <p className="mt-2 text-xs text-text-secondary">{delegationSummary}</p>}
      <p className="mt-2 text-xs leading-4 text-text-secondary">JCode roster · hover over a worker for its session ID.</p>
    </section>
  )
}
