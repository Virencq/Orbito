import type { CoworkProject } from '../stores/workspaceStore'
import { normalizeProjectPath } from './projectPaths'

export const projectNameKey = (name?: string) =>
  (name || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')

export function projectSessions(project: Partial<CoworkProject>) {
  return [...new Set([...(project.sessionIds || []), project.sessionId].filter((id): id is string => !!id))]
}

export function findProject(projects: CoworkProject[], incoming: Partial<CoworkProject>) {
  const exact = projects.find((p) => p.id === incoming.id || (!!incoming.id && p.mergedIds?.includes(incoming.id)))
  if (exact) return { match: exact, reason: 'ID' }
  const folder = normalizeProjectPath(incoming.path || '')
  const sameFolder = folder ? projects.filter((p) => normalizeProjectPath(p.path || '') === folder) : []
  if (sameFolder.length === 1) return { match: sameFolder[0], reason: 'folder' }
  if (sameFolder.length > 1) return { reason: 'ambiguous' }
  const name = projectNameKey(incoming.name)
  const sameName = name ? projects.filter((p) => projectNameKey(p.name) === name) : []
  if (sameName.length === 1 && (!folder || !sameName[0].path)) return { match: sameName[0], reason: 'name' }
  return { reason: sameName.length ? 'ambiguous' : 'new' }
}

export function combineProjects(keep: CoworkProject, source: Partial<CoworkProject>): CoworkProject {
  const ids = new Set([...(keep.mergedIds || []), ...(source.mergedIds || [])])
  if (source.id && source.id !== keep.id) ids.add(source.id)
  const sessionIds = [...new Set([...projectSessions(keep), ...projectSessions(source)])]
  const instructions = keep.instructions?.trim() ? keep.instructions : source.instructions
  const path = keep.path || source.path
  if (
    sessionIds.length === (keep.sessionIds?.length ?? 0) &&
    sessionIds.every((id, i) => keep.sessionIds?.[i] === id) &&
    ids.size === (keep.mergedIds?.length ?? 0) &&
    instructions === keep.instructions &&
    path === keep.path
  )
    return keep
  return { ...keep, path, instructions, sessionIds, mergedIds: [...ids], updatedAt: Date.now() }
}

export function planProjects(current: CoworkProject[], incoming: Partial<CoworkProject>[]) {
  const projects = [...current]
  const targets = new Map<string, string>()
  let created = 0,
    matched = 0,
    skipped = 0
  const preview = incoming.map((source) => {
    const { match, reason } = findProject(projects, source)
    if (match) {
      projects[projects.indexOf(match)] = combineProjects(match, source)
      if (source.id) targets.set(source.id, match.id)
      matched++
    } else if (reason === 'new') {
      const id = source.id || crypto.randomUUID()
      if (source.id) targets.set(source.id, id)
      projects.push({
        ...source,
        id,
        name: source.name || 'Imported project',
        swarmMode: source.swarmMode ?? 'automatic',
        createdAt: source.createdAt || Date.now(),
        updatedAt: source.updatedAt || Date.now(),
      })
      created++
    } else skipped++
    return { source, match, reason }
  })
  return { projects, targets, created, matched, skipped, preview }
}

export function isClaudeProject(id: string) {
  return /^(claude-project-|claude-session-|claudeportable-)/.test(id)
}
