import { useState, useEffect, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useTaskStore } from '../../stores/taskStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { useAgentStore } from '../../stores/agentStore'
import { useAppStore } from '../../stores/appStore'
import { useSkillStore } from '../../stores/skillStore'
import { useMCPStore } from '../../stores/mcpStore'
import { parseSchedule, nextScheduledRunAt } from '../../types/task'
import { useOperations, policy, lookup } from '../../utils/operations'
import { restore, lead, type Checkpoint } from '../../utils/projectOperations'
import { getDatabase } from '../../utils/database'
import { backup, categories, importBackup, download, statusPage } from '../../utils/portable'
import { timings } from '../../utils/performanceDiagnostics'
import './operations.css'

const tabs = ['Inbox', 'Project', 'Memory', 'Workflows', 'History', 'Search', 'System', 'Backup']
const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id])
const date = (n: number) => new Date(n).toLocaleString()
type Run = {
  task: string
  agent: string
  status: string
  elapsed: number
  tokens: number | null
  tools: number
  at: number
  content: string
}
export default function Operations({
  close,
  initial,
  search,
  draft,
}: {
  draft?: { projectId?: string; when: string; text: string }
  close: () => void
  initial?: string
  search: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [tab, show] = useState(draft ? 'Workflows' : search ? 'Search' : 'Inbox')
  const workspace = useWorkspaceStore()
  const projects = [
    ...workspace.projects.map((p) => ({ ...p, mode: 'Cowork' })),
    ...workspace.codeProjects.map((p) => ({ ...p, mode: 'Code' })),
  ]
  const [id, select] = useState((draft ? draft.projectId : initial) ?? '')
  const project = projects.find((p) => p.id === id)
  const ops = useOperations(),
    tasks = useTaskStore(),
    agents = useAgentStore((s) => s.agents)
  const sessions = useAppStore((s) => s.sessions),
    skills = useSkillStore((s) => s.skills)
  const connectors = useMCPStore()
  const rules = policy(id)
  const filtered = tasks.tasks.filter((t) => !id || t.projectId === id)
  const attention = filtered.filter((t) => ['failed', 'waiting_for_approval'].includes(t.lastStatus))
  const [msg, say] = useState(''),
    [text, write] = useState(draft?.text ?? ''),
    [name, rename] = useState(''),
    [when, schedule] = useState(draft?.when ?? 'every 1d')
  const [pass, password] = useState(''),
    [groups, choose] = useState(categories)
  const [query, find] = useState(''),
    [results, setResults] = useState<{ label: string; detail: string }[]>([])
  const [runs, setRuns] = useState<Run[]>([]),
    [copies, setCopies] = useState<Checkpoint[]>([])
  const [revision, refresh] = useState(0),
    [auto, start] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  async function attempt(fn: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    say('')
    try {
      await fn()
      refresh((n) => n + 1)
      say('Saved.')
    } catch (e) {
      say(String(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    dialog.current?.showModal()
    if (search) dialog.current?.querySelector('input')?.focus()
    void invoke<boolean>('startup_preference', { enable: null })
      .then(start)
      .catch(() => {})
  }, [])
  useEffect(() => {
    let stale = false
    setRuns([])
    setCopies([])
    if (tab === 'History')
      void getDatabase()
        .then(async (db) => {
          const ids=JSON.stringify([id,...(workspace.projects.find(p=>p.id===id)?.mergedIds??[])])
          const rows = await db.select<Run[]>(
            "SELECT * FROM run_history WHERE (?='' OR project IN (SELECT value FROM json_each(?))) ORDER BY id DESC LIMIT 100",
            [id, ids],
          )
          const snapshots = id
            ? await db.select<Checkpoint[]>(
                'SELECT * FROM checkpoints WHERE project IN (SELECT value FROM json_each(?)) AND root=? ORDER BY id DESC LIMIT 40',
                [ids, project?.path ?? ''],
              )
            : []
          if (!stale) {
            setRuns(rows)
            setCopies(snapshots)
          }
        })
        .catch((e) => {
          if (!stale) say(String(e))
        })
    return () => {
      stale = true
    }
  }, [id, tab, revision, project?.path])
  useEffect(() => {
    let stale = false
    setResults([])
    const q = query.trim().toLowerCase()
    if (!q || tab !== 'Search') return
    const timer = setTimeout(async () => {
      const entries = [
        ...projects.map((p) => ({ label: p.mode, detail: [p.name, p.path, p.instructions].join(' ') })),
        ...workspace.artifacts.map((a) => ({ label: 'Artifact', detail: a.name + ' ' + (a.path ?? '') })),
        ...sessions.map((s) => ({ label: 'Chat', detail: s.title ?? '' })),
        ...skills.map((s) => ({ label: 'Skill', detail: s.name + ' ' + s.description })),
        ...agents.flatMap((a) => [
          { label: 'Agent', detail: a.name + ' ' + a.description },
          ...(a.memories ?? [])
            .filter((m) => m.status === 'approved')
            .map((m) => ({ label: a.name, detail: m.content })),
        ]),
        ...tasks.tasks.map((t) => ({ label: t.name, detail: t.prompt })),
        ...ops.notes.map((n) => ({ label: n.source, detail: n.text })),
      ]
        .filter((r) => (r.label + ' ' + r.detail).toLowerCase().includes(q))
        .slice(0, 50)
      if (!stale) setResults(entries)
      try {
        const rows = await lookup(q)
        if (!stale)
          setResults([
            ...entries,
            ...rows.map((row) => {
              try {
                const parts = JSON.parse(row.detail)
                if (Array.isArray(parts))
                  return {
                    ...row,
                    detail: parts
                      .map((p) => p.text)
                      .filter(Boolean)
                      .join(' '),
                  }
              } catch {}
              return row
            }),
          ])
      } catch (e) {
        if (!stale) say(String(e))
      }
    }, 250)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [query, tab])
  const selected = filtered.slice().sort((a, b) => (b.lastRunAt ?? b.createdAt) - (a.lastRunAt ?? a.createdAt))
  const inboxGroups = [
    { title: 'Running', tasks: selected.filter(t => t.lastStatus === 'running') },
    { title: 'Needs you', tasks: attention },
    { title: 'Queued or paused', tasks: selected.filter(t => !attention.includes(t) && t.lastStatus !== 'running' && t.lastStatus !== 'completed') },
    { title: 'Done', tasks: selected.filter(t => t.lastStatus === 'completed') },
  ]
  const due = filtered.filter((t) => t.enabled && t.nextRunAt).sort((a, b) => a.nextRunAt! - b.nextRunAt!)[0]
  const change = (key: string, values: unknown) => ops.configure(id, { [key]: values })
  const brief = [
    attention.length + ' need attention',
    filtered.filter((t) => t.lastStatus === 'running').length + ' running',
    filtered.filter((t) => t.lastStatus === 'completed').length + ' completed',
  ]
  const template = (goal: string, label: string) => {
    write(goal)
    rename(label)
    show('Workflows')
  }
  return (
    <dialog ref={dialog} className="operations" onCancel={close} aria-label="Operations">
      <header>
        <strong>Operations</strong>
        <select
          value={id}
          aria-label="Project"
          onChange={(e) => {
            select(e.target.value)
            say('')
            if (!draft) {
              write('')
              rename('')
            }
          }}
        >
          <option value="">All projects</option>
          {projects.map((p) => (
            <option value={p.id} key={p.id}>
              {p.mode} · {p.name}
            </option>
          ))}
        </select>
        <button onClick={close}>Close</button>
      </header>
      <nav>
        {tabs.map((t) => (
          <button
            key={t}
            aria-pressed={tab === t}
            onClick={() => {
              show(t)
              say('')
            }}
          >
            {t}
            {t === 'Inbox' && attention.length ? ' · ' + attention.length : ''}
          </button>
        ))}
      </nav>
      <section>
        {(msg || tasks.error || busy) && <p role="status">{busy ? 'Working…' : msg || tasks.error}</p>}
        {['Inbox', 'Project'].includes(tab) && (
          <>
            <h2>{project?.name ?? 'All projects'}</h2>
            <p>{brief.join('   ·   ')}</p>
            <p>
              {ops.paused
                ? 'New runs paused'
                : due
                  ? 'Next scheduled · ' + due.name + ' · ' + date(due.nextRunAt!)
                  : 'No upcoming runs'}
            </p>
          </>
        )}
        {tab === 'Inbox' && (
          <>
            {!id && ops.briefingAt && ops.briefing && (
              <article>
                <strong>Daily briefing · {ops.briefing.day}</strong>
                <p>{ops.briefing.summary}</p>
                {ops.briefing.priorities.join(' · ')}
              </article>
            )}
            {inboxGroups.map(group => (
              <section key={group.title}>
                <h3>{group.title}</h3>
                {!group.tasks.length && <p>{group.title === 'Needs you' ? 'No outstanding requests.' : 'None'}</p>}
                {group.tasks.map(t => (
              <article key={t.id}>
                <strong>{t.name}</strong> · {t.lastStatus.replace(/_/g, ' ')} ·{' '}
                {t.agentRuntime?.agentName ?? 'Coordinator'}
                <p>{t.lastError || t.lastProgress}</p>
                {t.deliveryError && <p>Chat delivery failed · {t.deliveryError}</p>}
                {tasks.outputs[t.id]?.length > 0 && (
                  <details>
                    <summary>Latest output</summary>
                    <pre>{tasks.outputs[t.id][0].content}</pre>
                  </details>
                )}
                {t.pendingToolApproval ? (
                  <>
                    <p>{t.pendingToolApproval.toolName}</p>
                    {[false, true].map((v) => (
                      <button key={String(v)} onClick={() => attempt(() => tasks.approveProjectRunTool(t.id, v))}>
                        {v ? 'Approve' : 'Deny'}
                      </button>
                    ))}
                  </>
                ) : (
                  <>
                    {t.reviewRequired && (
                      <button
                        onClick={() => {
                          if (confirm('Accept this deliverable as complete?')) tasks.accept(t.id)
                        }}
                      >
                        Accept result
                      </button>
                    )}
                    {t.runUntilComplete && t.lastStatus === 'waiting_for_approval' && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault()
                          const answer = new FormData(e.currentTarget).get('answer')
                          if (answer) void attempt(() => tasks.respondToProjectRun(t.id, String(answer)))
                        }}
                      >
                        <input name="answer" placeholder="Clarification or correction" required />
                        <button>Resume with answer</button>
                      </form>
                    )}
                    {t.lastStatus !== 'completed' && (
                      <button onClick={() => attempt(() => tasks.toggleTask(t.id))}>
                        {t.enabled ? 'Pause' : 'Enable'}
                      </button>
                    )}
                    {t.lastStatus === 'failed' && !t.runUntilComplete && (
                      <button onClick={() => attempt(() => tasks.triggerRun(t.id))}>Retry now</button>
                    )}
                    {t.lastStatus === 'completed' && (
                      <button onClick={() => template(t.prompt, t.name)}>Reuse as workflow or skill</button>
                    )}
                  </>
                )}
              </article>
                ))}
              </section>
            ))}
            <button
              onClick={() =>
                download(new Blob([statusPage(selected, new Date())], { type: 'text/html' }), 'orbito-status.html')
              }
            >
              Export mobile status snapshot
            </button>
          </>
        )}
        {tab === 'Project' &&
          (!project ? (
            <p>Choose a project above to configure its team and limits.</p>
          ) : (
            <>
              <h3>Persistent team</h3>
              <p>Select the lead first. New runs use its saved profile. JCode assigns available workers.</p>
              {agents.map((a) => (
                <button
                  key={a.id}
                  aria-pressed={rules.team.includes(a.id)}
                  onClick={() => change('team', toggle(rules.team, a.id))}
                >
                  {rules.team[0] === a.id ? 'Lead · ' : ''}
                  {a.name}
                </button>
              ))}
              <h3>Execution limits</h3>
              {(['cycles', 'minutes', 'tools', 'retries'] as const).map((k) => (
                <label key={k}>
                  {k} {k === 'tools' || k === 'minutes' ? 'per cycle' : ''}
                  <input
                    type="number"
                    min={k === 'retries' ? 0 : 1}
                    max={1000}
                    value={rules[k]}
                    onChange={(e) => {
                      if (e.target.validity.valid && e.target.value) change(k, Math.floor(+e.target.value))
                    }}
                  />
                </label>
              ))}
              <label>
                Reported context tokens per cycle (0 disables)
                <input
                  type="number"
                  min={0}
                  max={10000000}
                  value={rules.contextTokens ?? 0}
                  onChange={(e) => {
                    if (e.target.validity.valid) change('contextTokens', +e.target.value)
                  }}
                />
              </label>
              <p>Only active if JCode reports ACP context usage. This does not measure billed tokens.</p>
              <h3>File verification for new project runs</h3>
              <input
                placeholder="Relative path, e.g. report.md"
                value={rules.check}
                onChange={(e) => change('check', e.target.value)}
              />
              <input
                placeholder="Required text, case sensitive"
                value={rules.contains}
                onChange={(e) => change('contains', e.target.value)}
              />
              <p>This checks one text match. Leave blank for manual review.</p>
              <h3>Automatic checkpoints</h3>
              <textarea
                placeholder="Existing UTF-8 files relative to the project, one per line"
                value={rules.files.join('\n')}
                onChange={(e) => change('files', e.target.value.split('\n'))}
              />
              <p>Before project prompts and runs. Up to 1 MB per file. Exclude secrets. Restore from History.</p>
              <h3>Required stdio connectors</h3>
              <p>Preflight before runs. JCode controls tool permissions.</p>
              {connectors.servers.map((s) => (
                <button
                  key={s.name}
                  aria-pressed={rules.connectors.includes(s.name)}
                  onClick={() => change('connectors', toggle(rules.connectors, s.name))}
                >
                  {s.name} · {connectors.serverStatuses[s.name]?.status ?? 'idle'}
                </button>
              ))}
            </>
          ))}
        {tab === 'Memory' && (
          <>
            <h2>{project?.name ?? 'Global'} memory</h2>
            <p>Saving an existing key replaces its value. Global notes are available to every project.</p>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
                const key = 'user:' + String(f.get('key')).trim()
                const scope = id || '*'
                if (
                  ops.notes.some((n) => n.project === scope && n.source === key) &&
                  !confirm('Replace the previous value?')
                )
                  return
                ops.remember(scope, key, String(f.get('value')))
                e.currentTarget.reset()
              }}
            >
              <input name="key" placeholder="Decision or topic" required />
              <textarea name="value" required maxLength={2000} placeholder="What should Orbito remember?" />
              <button>Remember</button>
            </form>
            {ops.notes
              .filter((n) => n.project === (id || '*'))
              .map((n) => (
                <article key={n.id}>
                  {n.source} · {date(n.at)}
                  <p>{n.text}</p>
                  <button onClick={() => ops.forget(n.id)}>Forget</button>
                </article>
              ))}
          </>
        )}
        {tab === 'Workflows' && (
          <>
            <h2>Reusable work</h2>
            <p>
              Choose a project and describe the steps in order. Each occurrence runs as one JCode prompt. Draft
              from chat with /workflow every 1d | Review open issues.
            </p>
            <input value={name} onChange={(e) => rename(e.target.value)} placeholder="Name" />
            <textarea
              rows={6}
              value={text}
              onChange={(e) => write(e.target.value)}
              placeholder="Audit the website, verify findings and prepare a report for review."
            />
            <input value={when} onChange={(e) => schedule(e.target.value)} placeholder="every 2h or 0 9 * * 1" />
            <button
              disabled={!project || !text.trim() || busy}
              onClick={() =>
                attempt(async () => {
                  const parsed = parseSchedule(when)
                  if (!nextScheduledRunAt(parsed)) throw Error('Invalid schedule')
                  await tasks.createTask({
                    name,
                    prompt: text,
                    schedule: parsed,
                    projectId: id,
                    workspaceDir: project?.path,
                    swarmMode: project?.swarmMode,
                    agentRuntime: lead(id, project?.path),
                  })
                })
              }
            >
              Schedule
            </button>
            <button
              disabled={!project || !text.trim() || busy}
              onClick={() =>
                attempt(() =>
                  tasks.startProjectRun({
                    name,
                    goal: text,
                    projectId: id,
                    workspaceDir: project?.path,
                    swarmMode: project?.swarmMode,
                  }),
                )
              }
            >
              Run until done
            </button>
            <button
              disabled={!text.trim() || !name.trim() || busy}
              onClick={() =>
                attempt(async () => {
                  const slug = name
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, '-')
                    .slice(0, 42)
                    .replace(/^-|-$/g, '')
                  if (!slug) throw Error('Use a skill name with letters or digits.')
                  const version = slug + '-v' + Date.now()
                  await useSkillStore.getState().addSkill(version, slug, text)
                })
              }
            >
              Save new global skill version
            </button>
            <h3>Skill versions</h3>
            {skills
              .filter((s) => /-v\d{13}$/.test(s.name))
              .map((s) => (
                <button key={s.name} onClick={() => template(s.content, s.name.replace(/-v\d+$/, ''))}>
                  {s.name}
                </button>
              ))}
          </>
        )}
        {tab === 'History' && (
          <>
            <h2>Recent cycles</h2>
            <p>Last 100 cycles. Counts reflect observed ACP calls.</p>
            {[...new Set(runs.map((r) => r.agent))].map((a) => {
              const owned = runs.filter((r) => r.agent === a)
              return (
                <article key={a}>
                  {a} · {owned.length} cycles · {owned.filter((r) => r.status === 'failed').length} failed ·{' '}
                  {owned.reduce((n, r) => n + r.tools, 0)} calls ·{' '}
                  {Math.round(owned.reduce((n, r) => n + r.elapsed, 0) / 1000)}s
                </article>
              )
            })}
            <h3>Checkpoints</h3>
            {!copies.length && <p>Select a project with protected files to see saved copies.</p>}
            {copies.map((c) => (
              <details key={c.id}>
                <summary>
                  {c.file} · {date(c.at)}
                </summary>
                <pre>{c.content}</pre>
                <button
                  disabled={filtered.some((t) => t.lastStatus === 'running' || t.pendingToolApproval)}
                  onClick={() => attempt(() => restore(c))}
                >
                  Restore this version
                </button>
              </details>
            ))}
            <h3>Execution log</h3>
            {runs.map((r, i) => (
              <details key={i}>
                <summary>
                  {date(r.at)} · {r.agent} · {r.status} ·{' '}
                  {r.tokens == null ? 'Context usage unavailable' : r.tokens + ' context tokens (peak)'}
                </summary>
                <pre>{r.content}</pre>
              </details>
            ))}
          </>
        )}
        {tab === 'Search' && (
          <>
            <h2>Search all workspaces</h2>
            <input
              autoFocus
              value={query}
              onChange={(e) => find(e.target.value)}
              placeholder="Chats, artifacts, projects, agents, memories, skills and runs"
            />
            {results.map((r, i) => (
              <article key={i}>
                <strong>{r.label}</strong>
                <pre>{r.detail}</pre>
              </article>
            ))}
          </>
        )}
        {tab === 'System' && (
          <>
            <h2>Background execution</h2>
            <p>Close hides Orbito. Quit stops the scheduler.</p>
            <button onClick={() => useOperations.setState({ paused: !ops.paused })}>
              {ops.paused ? 'Resume scheduling' : 'Pause new runs'}
            </button>
            <label>
              Parallel runs
              <select value={ops.parallel} onChange={(e) => useOperations.setState({ parallel: +e.target.value })}>
                {[1, 2, 3, 4].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            {auto !== undefined && (
              <button
                onClick={() =>
                  attempt(async () => start(await invoke<boolean>('startup_preference', { enable: !auto })))
                }
              >
                {auto ? 'Disable' : 'Enable'} Windows sign-in launch
              </button>
            )}
            <button
              onClick={() =>
                attempt(async () => {
                  if (
                    !ops.alerts &&
                    (typeof Notification === 'undefined' || (await Notification.requestPermission()) !== 'granted')
                  )
                    throw Error('Desktop notifications unavailable')
                  useOperations.setState({ alerts: !ops.alerts })
                })
              }
            >
              {ops.alerts ? 'Disable' : 'Enable'} notifications
            </button>
            <h3>Daily briefing</h3>
            <label>
              Local time
              <input
                type="time"
                value={ops.briefingAt ?? ''}
                onChange={(e) => useOperations.setState({ briefingAt: e.target.value, briefing: undefined })}
              />
            </label>
            <button onClick={() => useOperations.setState({ briefingAt: undefined, briefing: undefined })}>
              Disable briefing
            </button>
            <p>Summarize local work once a day in the all-projects Inbox.</p>
            <h3>Local performance</h3>
            {timings().map((t) => (
              <p key={t}>{t}</p>
            ))}
          </>
        )}
        {tab === 'Backup' && (
          <>
            <h2>Encrypted transfer</h2>
            <p>
              Includes selected records and skill preferences. Excludes credential stores, skill files, project
              files, checkpoints and execution archive. Conversations may contain sensitive information.
            </p>
            {categories.map((g) => (
              <button
                key={g}
                aria-pressed={groups.includes(g)}
                onClick={() => choose(groups.includes(g) ? groups.filter((x) => x !== g) : [...groups, g])}
              >
                {g}
              </button>
            ))}
            <input
              type="password"
              value={pass}
              onChange={(e) => password(e.target.value)}
              placeholder="Passphrase, minimum 12 characters"
            />
            <button disabled={busy || !groups.length} onClick={() => attempt(() => backup(pass, groups))}>
              Export .orbito
            </button>
            <label>
              Merge trusted backup
              <input
                type="file"
                accept=".orbito"
                disabled={busy || !groups.length}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void attempt(() => importBackup(file, pass, groups))
                  e.target.value = ''
                }}
              />
            </label>
          </>
        )}
      </section>
    </dialog>
  )
}
