import { useState } from 'react'
import { useWorkspaceStore, type CoworkProject } from '../../stores/workspaceStore'
import { useTaskStore } from '../../stores/taskStore'
import { useOperations } from '../../utils/operations'
import {
  combineProjects,
  findProject,
  isClaudeProject,
  projectSessions,
  projectNameKey,
} from '../../utils/projectMerge'
import { projectPathsEqual } from '../../utils/projectPaths'

function label(p: CoworkProject) {
  return [
    p.name,
    p.path || 'No folder',
    projectSessions(p).length + ' chats',
    isClaudeProject(p.id) ? 'Claude' : 'Orbito',
    p.id.slice(-6),
  ].join(' · ')
}

export function suggestions(projects: CoworkProject[]) {
  // Prefer original Orbito projects. For multiple imported copies keep the oldest.
  const sorted = [...projects].sort(
    (a, b) => Number(isClaudeProject(a.id)) - Number(isClaudeProject(b.id)) || a.createdAt - b.createdAt,
  )
  const keep: CoworkProject[] = []
  const pairs = new Map<string, string>()
  for (const p of sorted) {
    const { match } = findProject(keep, p)
    if (match && (isClaudeProject(p.id) || projectNameKey(match.name) === projectNameKey(p.name)))
      pairs.set(p.id, match.id)
    else keep.push(p)
  }
  return pairs
}

export function mergeDuplicates(pairs: Map<string, string>) {
  const store = useWorkspaceStore.getState()
  const projects = [...store.projects]
  const operations = useOperations.getState()
  const policies = { ...operations.policies }
  const tasks = useTaskStore.getState()
  const artifacts = [...store.artifacts]
  for (const [from, to] of pairs) {
    const source = projects.find((p) => p.id === from)
    const keep = projects.find((p) => p.id === to)
    if (!source || !keep || pairs.has(to)) throw Error('Choose a destination that is staying in Projects.')
    if (source.path && keep.path && !projectPathsEqual(source.path, keep.path))
      throw Error('Different workspace folders cannot be combined. Check ' + source.name + '.')
    if (
      tasks.tasks.some(
        (t) =>
          (t.projectId === from || t.projectId === to) && (t.lastStatus === 'running' || t.pendingToolApproval),
      )
    )
      throw Error('Finish the active run for ' + source.name + ' before merging.')
    if (policies[from] && policies[to] && JSON.stringify(policies[from]) !== JSON.stringify(policies[to]))
      throw Error('Different execution settings for ' + source.name + '. Align them in Operations first.')
    if (policies[from]) {
      policies[to] = policies[from]
      delete policies[from]
    }
    projects[projects.indexOf(keep)] = combineProjects(keep, source)
    if (source.instructions?.trim() && keep.instructions?.trim() && source.instructions !== keep.instructions) {
      artifacts.push({
        id: crypto.randomUUID(),
        name: source.name + ' · Previous instructions',
        type: 'memory',
        projectId: to,
        content: source.instructions,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    }
    for (let i = 0; i < artifacts.length; i++) {
      const a = artifacts[i]
      const legacy =
        a.id.startsWith('claude-memory-') &&
        !a.projectId &&
        from.startsWith('claude-project-') &&
        a.id.replace(/\\/g, '/').includes('/spaces/' + from.slice('claude-project-'.length) + '/')
      if (a.projectId === from || legacy) artifacts[i] = { ...a, projectId: to }
    }
  }
  const target = (id: string) => pairs.get(id) ?? id
  const notes = operations.notes.map((n) =>
    pairs.has(n.project) ? { ...n, project: target(n.project), source: n.source + ' · ' + n.project } : n,
  )
  const merged = {
    projects: projects.filter((p) => !pairs.has(p.id)),
    artifacts,
    pinnedProjectIds: [...new Set(store.pinnedProjectIds.map(target))],
  }
  // Keep original cards intact until dependent references have been reassigned.
  const moved = tasks.tasks.map((t) =>
    t.projectId && pairs.has(t.projectId) ? { ...t, projectId: target(t.projectId) } : t,
  )
  try {
    if (moved.some((t, i) => t !== tasks.tasks[i])) tasks.saveProjectLinks(moved)
    useOperations.setState({ policies, notes })
    useWorkspaceStore.setState(merged)
  } catch (error) {
    // Zustand updates in-memory values before its persistence write.
    try {
      useWorkspaceStore.setState(store)
    } catch {}
    try {
      useOperations.setState(operations)
    } catch {}
    if (useTaskStore.getState().tasks !== tasks.tasks) tasks.saveProjectLinks(tasks.tasks)
    throw error
  }
}

export function ProjectDuplicates() {
  const projects = useWorkspaceStore((s) => s.projects)
  const [selection, setSelection] = useState<Map<string, string>>()
  const [message, setMessage] = useState('')
  const proposed = suggestions(projects)
  const [all, showAll] = useState(false)
  if (projects.length < 2) return message ? <p role="status">{message}</p> : null
  return (
    <>
      <button
        className="text-xs text-text-secondary hover:underline"
        onClick={() => {
          setSelection(proposed)
          showAll(!proposed.size)
          setMessage('')
        }}
      >
        Merge duplicates{proposed.size ? ' (' + proposed.size + ')' : ''}
      </button>
      {selection && (
        <dialog
          ref={(el) => {
            if (el && !el.open) el.showModal()
          }}
          onCancel={() => setSelection(undefined)}
          className="m-auto max-h-[80vh] w-[min(820px,90vw)] overflow-auto rounded-xl bg-surface p-6 text-text backdrop:bg-black/50"
        >
          <h2 className="text-lg font-semibold">Merge duplicate projects</h2>
          <p className="my-3 text-sm">
            Keep the project on the right. Chats and pins move to it. Different instructions are saved in
            Artifacts. No files or conversations are deleted.
          </p>
          <label className="text-sm">
            <input type="checkbox" checked={all} onChange={() => showAll(!all)} /> Show all projects for manual
            matching
          </label>
          {projects
            .filter((p) => all || proposed.has(p.id) || selection.has(p.id))
            .map((p) => (
              <label
                key={p.id}
                className="grid grid-cols-2 items-center gap-4 border-b border-border py-3 text-xs"
              >
                <span className="break-all">{label(p)}</span>
                <select
                  className="min-w-0 rounded border border-border bg-surface p-2"
                  value={selection.get(p.id) ?? ''}
                  onChange={(e) => {
                    const next = new Map(selection)
                    if (e.target.value) next.set(p.id, e.target.value)
                    else next.delete(p.id)
                    setSelection(next)
                    setMessage('')
                  }}
                >
                  <option value="">Keep separate</option>
                  {projects
                    .filter((t) => t.id !== p.id && !selection.has(t.id))
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {label(t)}
                      </option>
                    ))}
                </select>
              </label>
            ))}
          {message && (
            <p role="alert" className="mt-3 text-sm">
              {message}
            </p>
          )}
          <div className="sticky bottom-0 flex justify-end gap-4 bg-surface py-3 text-sm">
            <button
              onClick={() => {
                setSelection(undefined)
                setMessage('')
              }}
            >
              Cancel
            </button>
            <button
              disabled={!selection.size}
              className="rounded-lg bg-accent px-3 py-2 text-white disabled:opacity-50"
              onClick={() => {
                try {
                  mergeDuplicates(selection)
                  setSelection(undefined)
                  setMessage('Merged ' + selection.size + ' duplicate projects.')
                } catch (e) {
                  setMessage(String(e))
                }
              }}
            >
              Merge {selection.size} selected
            </button>
          </div>
        </dialog>
      )}
      {!selection && message && (
        <span role="status" className="text-xs">
          {message}
        </span>
      )}
    </>
  )
}
