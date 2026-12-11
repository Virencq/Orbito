import type { ScheduledTask } from '../../types/task'
import type { ToolPart } from '../../types'

/** Identify actual ACP roster events and legacy delegated tool calls. */
export function isNativeSubagent(part: ToolPart): boolean {
  if (['swarm_worker', 'subagent', 'run_subagent', 'delegate_task', 'delegate_parallel'].includes(part.tool) || part.name === 'Run subagent') return true
  const args = part.args as { name?: unknown; prompt?: unknown; description?: unknown; agent_type?: unknown } | undefined
  return typeof args?.name === 'string' && typeof args?.prompt === 'string' && (typeof args?.description === 'string' || typeof args?.agent_type === 'string')
}

/** A spawn request is not a worker; only a roster event confirms worker identity. */
export function isSwarmSpawnAttempt(part: ToolPart): boolean {
  const name = (part.tool || part.name || '').toLowerCase()
  const args = part.args as { action?: unknown } | undefined
  return (name === 'swarm' || name === 'coordinating agents' || part.name?.toLowerCase() === 'coordinating agents') && args?.action === 'spawn'
}

interface SwarmActivityPanelProps {
  tasks: ScheduledTask[]
  /** Real foreground ACP chat activity; not a claim that child agents exist. */
  liveChat?: boolean
  workers?: ToolPart[]
  attempts?: ToolPart[]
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
export function SwarmActivityPanel({ tasks, liveChat = false, workers = [], attempts = [], hasPreviousTurn = false }: SwarmActivityPanelProps) {
  const active = tasks.filter((task) => task.lastStatus === 'running')
  const queued = tasks.filter((task) => task.lastStatus === 'pending')
  const attention = tasks.filter((task) => task.lastStatus === 'waiting_for_approval' || task.lastStatus === 'failed')
  const failedAttempts = attempts.filter((attempt) => attempt.state.status === 'error')
  const hasActivity = tasks.length > 0 || liveChat || workers.length > 0 || attempts.length > 0
  const isActive = liveChat || active.length > 0

  return (
    <section className="border-b border-[#33332f] px-5 py-4" aria-label="Swarm activity">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-[13px] font-semibold text-[#e9e7e2]">Swarm activity</h2>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[10px] ${isActive ? 'border-cyan-400/20 text-cyan-300' : 'border-[#3b3b36] text-[#aaa79f]'}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${isActive ? 'bg-cyan-400 motion-safe:animate-pulse' : 'bg-[#77756e]'}`} />
          {isActive ? 'Active' : failedAttempts.length && !workers.length ? 'Spawn failed' : hasActivity || hasPreviousTurn ? 'Idle' : 'Standby'}
        </span>
      </div>

      <div className="relative overflow-hidden rounded-xl border border-[#303b40] bg-[radial-gradient(ellipse_at_top,rgba(34,211,238,.08),transparent_65%),#171c1e] p-3">
        <div className="relative mx-auto flex w-full flex-col items-center">
          <div className={`relative z-10 flex h-12 w-12 items-center justify-center rounded-full border ${isActive ? 'border-cyan-300/60 shadow-[0_0_18px_rgba(34,211,238,.16)]' : 'border-[#465257]'} bg-[#1d292d]`}>
            <span className={`absolute inset-1 rounded-full border border-cyan-300/20 ${isActive ? 'motion-safe:animate-pulse' : ''}`} />
            <span className="text-[10px] font-semibold tracking-widest text-cyan-200">OR</span>
          </div>
          <div className="mt-2 text-[11px] font-medium text-[#e2edef]">Project coordinator</div>
          <div className="text-[10px] text-[#829398]">JCode swarm runtime</div>
          <div className={`relative my-3 h-5 w-px bg-gradient-to-b from-cyan-300/50 to-[#435257] ${isActive ? 'motion-safe:animate-pulse' : ''}`} />
        </div>

        {hasActivity ? (
          <div className="space-y-2">
            {liveChat && <div className="flex items-center gap-2 rounded-lg border border-cyan-400/20 bg-cyan-400/5 px-2.5 py-2"><span className="h-2 w-2 shrink-0 rounded-full bg-cyan-300 motion-safe:animate-pulse"/><div className="min-w-0 flex-1"><div className="text-[11px] font-medium text-[#e2edef]">Live JCode session</div><div className="text-[10px] text-[#829398]">Processing project request</div></div></div>}
            {attempts.length > 0 && <div className="space-y-1">
              <div className="text-[10px] text-[#a7bdc4]">{attempts.length} spawn request{attempts.length === 1 ? '' : 's'} · {failedAttempts.length} failed</div>
              {attempts.slice(-8).map((attempt) => {
                const args = attempt.args as { label?: string } | undefined
                const status = attempt.state.status
                const detail = status === 'error' ? attempt.state.error : status === 'completed' ? attempt.state.output : undefined
                return <details key={attempt.id} className="rounded-md border border-white/[0.08] px-2 py-1.5 text-[10px]">
                  <summary className={`cursor-pointer ${status === 'error' ? 'text-red-300' : 'text-[#a7bdc4]'}`}>{args?.label || 'Swarm spawn'} · {status === 'completed' ? 'Accepted — awaiting roster' : status === 'error' ? 'Failed' : status === 'running' ? 'Spawning' : 'Queued'}</summary>
                  {detail && <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap break-words text-[#a7bdc4]">{detail}</pre>}
                </details>
              })}
              {!workers.length && <div className="text-[10px] text-[#a7bdc4]">{failedAttempts.length === attempts.length ? 'No worker confirmed: spawn requests failed.' : 'No worker roster received yet. Accepted requests alone do not confirm running workers.'}</div>}
            </div>}
            {workers.slice(0, 8).map((worker) => {
              const args = worker.args as { name?: string; description?: string; run_in_background?: boolean; rosterState?: string; stopReason?: string } | undefined
              const running = worker.state.status === 'running'
              const queued = worker.state.status === 'pending'
              const failed = worker.state.status === 'error'
              const submitted = worker.state.status === 'completed' && args?.run_in_background
              const label = args?.stopReason === 'cancelled' ? 'Stopped' : args?.rosterState === 'requires_action' ? 'Needs action' : running ? (liveChat ? 'Running' : 'Last seen running') : failed ? 'Failed' : args?.rosterState === 'idle' && !args.stopReason ? 'Idle' : args?.rosterState === 'unknown' ? 'Unknown' : queued ? 'Queued' : submitted ? 'Dispatched' : 'Completed'
              return <div key={worker.id} className="relative flex items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.025] px-2.5 py-2">
                <span className={`h-7 w-7 shrink-0 grid place-items-center rounded-full border ${running ? 'border-cyan-300/50 bg-cyan-300/10' : 'border-[#465257]'}`}><span className={`h-2 w-2 rounded-full ${running && liveChat ? 'bg-cyan-300 motion-safe:animate-pulse' : failed ? 'bg-red-400' : queued || submitted ? 'bg-[#78858a]' : 'bg-emerald-400'}`}/></span>
                <span className="min-w-0 flex-1"><span className="block truncate text-[11px] font-medium text-[#e2edef]">{args?.name || worker.name || 'JCode subagent'}</span><span className="block truncate text-[10px] text-[#829398]">{typeof worker.result === 'string' ? worker.result : args?.description || 'Delegated task'}</span></span>
                <span className="text-[9px] text-[#a7bdc4]">{label}</span>
              </div>
            })}
            {tasks.slice(0, 5).map((task) => {
              const running = task.lastStatus === 'running'
              const waiting = task.lastStatus === 'waiting_for_approval'
              const failed = task.lastStatus === 'failed'
              return (
                <div key={task.id} className="relative flex items-center gap-2 rounded-lg border border-white/[0.06] bg-white/[0.025] px-2.5 py-2">
                  <span className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full border ${running ? 'border-cyan-300/50 bg-cyan-300/10' : waiting || failed ? 'border-amber-300/30 bg-amber-300/5' : 'border-[#465257] bg-[#22292b]'}`}>
                    <span className={`h-2 w-2 rounded-full ${running ? 'bg-cyan-300 motion-safe:animate-pulse' : waiting ? 'bg-amber-300' : failed ? 'bg-red-400' : task.lastStatus === 'completed' ? 'bg-emerald-400' : 'bg-[#78858a]'}`} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] font-medium text-[#e2edef]">{task.agentRuntime?.agentName || 'JCode worker'}</span>
                    <span className="block truncate text-[10px] text-[#829398]">{task.lastProgress || task.name}</span>
                  </span>
                  <span className={`shrink-0 text-[9px] ${running ? 'text-cyan-300' : waiting || failed ? 'text-amber-300' : 'text-[#829398]'}`}>{statusLabel(task.lastStatus)}</span>
                </div>
              )
            })}
            {tasks.length > 5 && <div className="text-center text-[10px] text-[#829398]">+{tasks.length - 5} more project runs</div>}
          </div>
        ) : (
          <div className="pb-1 text-center text-[10px] leading-5 text-[#829398]">{hasPreviousTurn ? 'No swarm spawn requests or worker events were reported for the last response.' : 'No project activity yet. Send a project task to begin.'}</div>
        )}
      </div>

      <div className="mt-3 flex items-center gap-3 text-[10px] text-[#929a9c]">
        <span>{workers.length} workers · {liveChat ? workers.filter((worker) => worker.state.status === 'running').length : 0} live</span>
        <span>{active.length} background runs</span>
        <span>{queued.length} queued</span>
        <span>{attention.length + failedAttempts.length} needs attention</span>
      </div>
      <p className="mt-2 text-[10px] leading-4 text-[#707d81]">Worker nodes reflect JCode ACP roster events. After a turn, the panel retains the last observed status; background runs are separate.</p>
    </section>
  )
}
