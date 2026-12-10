import { useEffect, useMemo, useState } from 'react'
import { Activity, ArrowRight, Bot, CalendarClock, CheckCircle2, CircleDot, Clock3, Plus, Users, X } from 'lucide-react'
import { useAgentStore } from '../../stores/agentStore'
import { useTaskStore } from '../../stores/taskStore'

type Props = { onOpenTasks: () => void }

const statusLabel: Record<string, string> = {
  pending: 'Queued',
  running: 'Running',
  waiting_for_approval: 'Needs approval',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Paused',
}

export function WorkforcePage({ onOpenTasks }: Props) {
  const agents = useAgentStore((state) => state.agents)
  const activeAgentId = useAgentStore((state) => state.activeAgentId)
  const createAgent = useAgentStore((state) => state.createAgent)
  const setActiveAgent = useAgentStore((state) => state.setActiveAgent)
  const updateAgent = useAgentStore((state) => state.updateAgent)
  const addMemoryCandidate = useAgentStore((state) => state.addMemoryCandidate)
  const reviewMemory = useAgentStore((state) => state.reviewMemory)
  const tasks = useTaskStore((state) => state.tasks)
  const [showCreate, setShowCreate] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const selectedAgent = agents.find((agent) => agent.id === activeAgentId) || agents[0]
  const [trainingRules, setTrainingRules] = useState('')
  const [trainingIdentity, setTrainingIdentity] = useState('')
  const [knowledgeDraft, setKnowledgeDraft] = useState('')

  useEffect(() => {
    setTrainingRules(selectedAgent?.rules || '')
    setTrainingIdentity(selectedAgent?.identity || '')
  }, [selectedAgent?.id])

  const counts = useMemo(() => ({
    running: tasks.filter((task) => task.lastStatus === 'running').length,
    queued: tasks.filter((task) => task.enabled && task.lastStatus === 'pending').length,
    completed: tasks.filter((task) => task.lastStatus === 'completed').length,
  }), [tasks])

  const submitAgent = () => {
    const cleanName = name.trim()
    if (!cleanName) return
    createAgent(cleanName, description.trim())
    setName('')
    setDescription('')
    setShowCreate(false)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg text-text">
      <div className="mx-auto w-full max-w-6xl px-6 py-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[.14em] text-text-tertiary">
              <Users size={14} /> Orbito organization
            </div>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight">AI Workforce</h1>
            <p className="mt-1 max-w-2xl text-sm text-text-secondary">
              Organize agents, assign work and supervise execution from one workspace.
            </p>
          </div>
          <button onClick={() => setShowCreate(true)} className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-3.5 text-sm font-medium text-white hover:opacity-90">
            <Plus size={15} /> Create agent
          </button>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Metric icon={<Users size={17} />} label="Registered agents" value={agents.length} />
          <Metric icon={<Activity size={17} />} label="Running tasks" value={counts.running} />
          <Metric icon={<Clock3 size={17} />} label="Queued schedules" value={counts.queued} />
          <Metric icon={<CheckCircle2 size={17} />} label="Completed tasks" value={counts.completed} />
        </div>

        <section className="mt-8">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold">Agent roster</h2>
              <p className="mt-0.5 text-xs text-text-tertiary">Your existing agents and their configured roles.</p>
            </div>
            <span className="text-xs text-text-tertiary">{agents.length} agents</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {agents.map((agent) => {
              const selected = agent.id === activeAgentId
              return (
                <button key={agent.id} onClick={() => setActiveAgent(agent.id)} className={`rounded-xl border p-4 text-left transition-colors hover:border-accent/50 ${selected ? 'border-accent/60 bg-accent/5' : 'border-border bg-surface'}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface-secondary text-xl">{agent.avatar || '🤖'}</div>
                    {selected ? <span className="rounded-full bg-accent/10 px-2 py-1 text-[10px] font-medium text-accent">Selected</span> : <span className="text-[10px] text-text-tertiary">Configured</span>}
                  </div>
                  <div className="mt-3 truncate text-sm font-semibold">{agent.name}</div>
                  <p className="mt-1 min-h-9 text-xs leading-5 text-text-secondary">{agent.description || 'No role description yet.'}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    <Tag>{agent.conversationMode}</Tag>
                    <Tag>{agent.skills.length} skills</Tag>
                    <Tag>{agent.workspaceRoots.length} workspaces</Tag>
                  </div>
                </button>
              )
            })}
          </div>
        </section>

        <section className="mt-8 rounded-xl border border-border bg-surface">
          <div className="border-b border-border px-4 py-3.5">
            <h2 className="text-sm font-semibold">Teaching studio</h2>
            <p className="mt-0.5 text-xs text-text-tertiary">Define how the selected agent works and curate its approved knowledge.</p>
          </div>
          {selectedAgent ? (
            <div className="space-y-4 p-4">
              <div className="text-xs font-medium text-text-secondary">Teaching: {selectedAgent.name}</div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-text-secondary">Agent instructions and operating rules</label>
                <textarea value={trainingRules} onChange={(event) => setTrainingRules(event.target.value)} rows={5} placeholder="Describe responsibilities, workflow, constraints, quality standards and escalation rules..." className="w-full resize-y rounded-lg border border-border bg-surface-secondary px-3 py-2.5 text-sm leading-5 outline-none focus:border-accent" />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-text-secondary">Identity and role context</label>
                <textarea value={trainingIdentity} onChange={(event) => setTrainingIdentity(event.target.value)} rows={3} placeholder="Who is this agent, what is its role, and what outcomes is it accountable for?" className="w-full resize-y rounded-lg border border-border bg-surface-secondary px-3 py-2.5 text-sm leading-5 outline-none focus:border-accent" />
              </div>
              <div className="flex justify-end">
                <button onClick={() => updateAgent(selectedAgent.id, { rules: trainingRules, identity: trainingIdentity })} className="rounded-lg bg-accent px-3 py-2 text-xs font-medium text-white hover:opacity-90">Save teaching</button>
              </div>
              <div className="border-t border-border pt-4">
                <div className="text-xs font-semibold">Knowledge review</div>
                <p className="mt-0.5 text-[11px] text-text-tertiary">Notes stay as candidates until explicitly approved.</p>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <input value={knowledgeDraft} onChange={(event) => setKnowledgeDraft(event.target.value)} placeholder="Add a fact, process note or approved reference..." className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-surface-secondary px-3 text-xs outline-none focus:border-accent" />
                  <button disabled={!knowledgeDraft.trim()} onClick={() => { addMemoryCandidate(selectedAgent.id, knowledgeDraft, 'agent'); setKnowledgeDraft('') }} className="rounded-lg border border-border px-3 py-2 text-xs font-medium disabled:opacity-40">Add knowledge</button>
                </div>
                <div className="mt-3 space-y-2">
                  {selectedAgent.memories.slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, 8).map((memory) => (
                    <div key={memory.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2">
                      <p className="min-w-0 flex-1 text-xs leading-5 text-text-secondary">{memory.content}</p>
                      <span className="text-[10px] text-text-tertiary">{memory.status}</span>
                      {memory.status === 'candidate' && <button onClick={() => reviewMemory(selectedAgent.id, memory.id, 'approved')} className="text-[10px] font-medium text-accent">Approve</button>}
                      {memory.status === 'candidate' && <button onClick={() => reviewMemory(selectedAgent.id, memory.id, 'rejected')} className="text-[10px] text-text-tertiary">Reject</button>}
                    </div>
                  ))}
                  {selectedAgent.memories.length === 0 && <p className="text-[11px] text-text-tertiary">No knowledge notes added yet.</p>}
                </div>
              </div>
            </div>
          ) : <div className="p-4 text-xs text-text-tertiary">Create an agent to start teaching it.</div>}
        </section>

        <section className="mt-8 rounded-xl border border-border bg-surface">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3.5">
            <div>
              <h2 className="text-sm font-semibold">Task operations</h2>
              <p className="mt-0.5 text-xs text-text-tertiary">Scheduled work and recent execution state.</p>
            </div>
            <button onClick={onOpenTasks} className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-xs font-medium hover:bg-surface-hover">
              Open task manager <ArrowRight size={13} />
            </button>
          </div>
          {tasks.length === 0 ? (
            <div className="px-4 py-9 text-center">
              <CalendarClock className="mx-auto mb-2 text-text-tertiary" size={22} />
              <div className="text-sm font-medium">No tasks scheduled</div>
              <p className="mt-1 text-xs text-text-tertiary">Create a task to start building your agent work queue.</p>
              <button onClick={onOpenTasks} className="mt-3 text-xs font-medium text-accent hover:underline">Create a task</button>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {tasks.slice().sort((a, b) => (b.lastStartedAt || b.createdAt) - (a.lastStartedAt || a.createdAt)).slice(0, 6).map((task) => (
                <div key={task.id} className="flex items-center gap-3 px-4 py-3">
                  <CircleDot size={15} className={task.lastStatus === 'running' ? 'text-accent' : 'text-text-tertiary'} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{task.name}</div>
                    <div className="mt-0.5 truncate text-[11px] text-text-tertiary">{task.agentRuntime?.agentName || 'Unassigned'} · {task.schedule.display}</div>
                  </div>
                  <span className="shrink-0 rounded-full bg-surface-secondary px-2 py-1 text-[10px] text-text-secondary">{statusLabel[task.lastStatus] || task.lastStatus}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <div className="mt-5 flex items-start gap-2 rounded-lg border border-border/70 bg-surface-secondary/50 p-3 text-xs leading-5 text-text-secondary">
          <Bot size={15} className="mt-0.5 shrink-0" />
          <p>Agent roster and task visibility are connected to Orbito's existing stores. Native multi-agent delegation, independent workers and provider-neutral execution are the next runtime milestones; this dashboard does not represent those capabilities as active yet.</p>
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-[120] grid place-items-center bg-black/40 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowCreate(false) }}>
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Create agent</h2>
              <button onClick={() => setShowCreate(false)} className="grid h-8 w-8 place-items-center rounded-lg hover:bg-surface-hover" aria-label="Close"><X size={16}/></button>
            </div>
            <label className="mt-4 block text-xs font-medium text-text-secondary">Agent name</label>
            <input autoFocus value={name} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') submitAgent() }} placeholder="e.g. Research analyst" className="mt-1.5 h-10 w-full rounded-lg border border-border bg-surface-secondary px-3 text-sm outline-none focus:border-accent" />
            <label className="mt-3 block text-xs font-medium text-text-secondary">Role description</label>
            <textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={3} placeholder="What should this agent be responsible for?" className="mt-1.5 w-full resize-y rounded-lg border border-border bg-surface-secondary px-3 py-2 text-sm outline-none focus:border-accent" />
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setShowCreate(false)} className="rounded-lg px-3 py-2 text-xs text-text-secondary hover:bg-surface-hover">Cancel</button>
              <button disabled={!name.trim()} onClick={submitAgent} className="rounded-lg bg-accent px-3 py-2 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-40">Create agent</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function Metric({ icon, label, value }: { icon: React.ReactNode; label: string; value: number }) {
  return (
    <div className="rounded-xl border border-border bg-surface p-4">
      <div className="flex items-center gap-2 text-text-tertiary">{icon}<span className="text-[11px]">{label}</span></div>
      <div className="mt-2 text-2xl font-semibold tabular-nums">{value}</div>
    </div>
  )
}

function Tag({ children }: { children: React.ReactNode }) {
  return <span className="rounded-md bg-surface-secondary px-2 py-1 text-[10px] text-text-tertiary">{children}</span>
}
