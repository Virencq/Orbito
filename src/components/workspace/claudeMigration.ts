import { planProjects, combineProjects } from '../../utils/projectMerge'
import { invoke } from '@tauri-apps/api/core'
import { useAppStore } from '../../stores'
import { useWorkspaceStore, type CoworkProject } from '../../stores/workspaceStore'
import { useSkillStore } from '../../stores/skillStore'
import { useMCPStore } from '../../stores/mcpStore'
import { getDatabase, getMessages } from '../../utils/database'
import type { MCPServerConfig } from '../../types/mcp'

export interface Scan {
  roots: string[]
  conversations: any[]
  projects: Partial<CoworkProject>[]
  notes: { path: string; name: string; content: string; projectId?: string }[]
  skills: string[]
  connectors: MCPServerConfig[]
  skipped: number
}

export const categories = {
  projects: 'Projects and instructions',
  conversations: 'Chat and Cowork history',
  notes: 'Memory notes as readable artifacts',
  skills: 'Skills including supporting files and scripts',
  connectors: 'MCP names and transport types (disabled)',
}
export type Choices = Record<keyof typeof categories, boolean>

export function prepare(data: Scan) {
  const projects = new Map<string, Partial<CoworkProject>>()
  for (const p of data.projects) {
    if (!p.id) continue
    const previous = projects.get(p.id)
    projects.set(p.id, {
      id: p.id,
      name: p.name || previous?.name || p.id,
      instructions: p.instructions || previous?.instructions,
      path: p.path || previous?.path,
    })
  }
  for (const n of data.notes) {
    if (n.projectId && !projects.has(n.projectId))
      projects.set(n.projectId, { id: n.projectId, name: n.projectId })
  }
  return {
    ...data,
    projects: [...projects.values()],
    skills: [...new Set(data.skills)],
    connectors: [...new Map(data.connectors.map((c) => [c.name, c])).values()],
  }
}

function timestamp(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n
  return typeof value === 'string' ? Date.parse(value) || null : null
}

function messageText(raw: any): string {
  if (typeof raw.text === 'string' && raw.text.trim()) return raw.text
  const content = raw.content ?? raw.message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((p) =>
      typeof p === 'string' ? p : (!p?.type || p.type === 'text') && typeof p?.text === 'string' ? p.text : '',
    )
    .filter(Boolean)
    .join('\n')
}

export async function importChats(chats: any[]) {
  const db = await getDatabase()
  let added = 0,
    messages = 0
  const links = new Map<string, Set<string>>()
  for (const chat of chats) {
    const rows = chat?.chat_messages ?? chat?.messages
    if (!Array.isArray(rows)) continue
    const source = String(
      chat.uuid ||
        chat.id ||
        chat.conversation_id ||
        (chat.name || chat.title || 'chat') + '-' + (chat.created_at || ''),
    )
    // Keep session keys compatible with earlier export imports.
    const id = 'claude-' + source.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80)
    const title = String(chat.name || chat.title || 'Imported Claude chat')
    const start = timestamp(chat.created_at ?? chat.createdAt) || timestamp(rows[0]?.created_at) || Date.now()
    const parsed = rows.flatMap((raw, index) => {
      if (!raw) return []
      const sender = String(raw.sender || raw.role || raw.message?.role || raw.author?.role || '').toLowerCase()
      if (!['assistant', 'human', 'user', 'claude'].includes(sender)) return []
      const role = ['human', 'user'].includes(sender) ? 'user' : 'assistant'
      const text = messageText(raw)
      if (!text.trim()) return []
      const created = timestamp(raw.created_at ?? raw.timestamp ?? raw.updated_at) || start + index
      const legacy = 'claude-' + id + '-' + index
      const key = raw.uuid || raw.id
      const mid = key ? id + ':msg:' + key : legacy
      const parts = [{ id: mid + '-text', type: 'text', text, time: { created } }]
      const info = { id: mid, sessionID: id, role, time: { created } }
      return [
        {
          mid,
          legacy,
          created,
          values: [mid, id, role, JSON.stringify(parts), JSON.stringify(info), created],
        },
      ]
    })
    if (!parsed.length) continue
    // Keep original audit IDs and legacy indexes stable during repair. Insert a
    // separately identified prompt only when the source actually supplies it.
    const initialPrompt = typeof chat.initial_prompt === 'string' ? chat.initial_prompt.trim() : ''
    if (initialPrompt && parsed[0].values[2] === 'assistant') {
      const mid = id + ':initial-prompt'
      const created = Math.min(start, parsed[0].created - 1)
      const info = { id: mid, sessionID: id, role: 'user', time: { created } }
      const parts = [{ id: mid + '-text', type: 'text', text: initialPrompt, time: { created } }]
      parsed.push({ mid, legacy: mid, created, values: [mid, id, 'user', JSON.stringify(parts), JSON.stringify(info), created] })
    }
    const last = parsed.reduce((n, m) => Math.max(n, m.created), start)
    const session = await db.execute(
      'INSERT OR IGNORE INTO sessions (id,title,created_at,updated_at) VALUES (?,?,?,?)',
      [id, title, start, last],
    )
    added += session.rowsAffected
    const existing = new Set(
      (await db.select<{ id: string }[]>('SELECT id FROM messages WHERE session_id = ?', [id])).map((m) => m.id),
    )
    const firstStored = existing.size ? (await db.select<{ role: string }[]>('SELECT role FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 1', [id]))[0] : undefined
    const missing = parsed.filter((m) => !existing.has(m.mid) && !existing.has(m.legacy)
      && !(m.mid === id + ':initial-prompt' && firstStored?.role === 'user'))
    for (let i = 0; i < missing.length; i += 100) {
      const batch = missing.slice(i, i + 100)
      const result = await db.execute(
        'INSERT OR IGNORE INTO messages (id,session_id,role,parts,info,created_at) VALUES ' +
          batch.map(() => '(?,?,?,?,?,?)').join(','),
        batch.flatMap((m) => m.values),
      )
      messages += result.rowsAffected
    }
    if (missing.length) {
      await db.execute('UPDATE sessions SET updated_at=MAX(updated_at,?) WHERE id=?', [last, id])
      const before = useAppStore.getState().sessionMessages[id]
      if (before) {
        const loaded = await getMessages(id)
        if (useAppStore.getState().sessionMessages[id] === before) {
          useAppStore.setState((s) => ({ sessionMessages: { ...s.sessionMessages, [id]: loaded } }))
        }
      }
    }
    const project =
      chat.projectId ||
      chat.project_id ||
      chat.project_uuid ||
      chat.project?.uuid ||
      chat.project?.id ||
      chat.spaceId ||
      chat.space_id
    if (project) {
      const ids = links.get(String(project)) || new Set<string>()
      ids.add(id)
      links.set(String(project), ids)
    }
  }
  if (added || messages) await useAppStore.getState().loadFromDb()
  return { added, messages, links }
}

export async function importLocal(data: Scan, choices: Choices) {
  const results: string[] = []
  const { added, messages, links } = await importChats(choices.conversations ? data.conversations : [])
  results.push(added + ' new chats', messages + ' new messages')
  let notes = 0,
    skills = 0,
    connectors = 0,
    failed = 0
  const plan = applyProjects(data.projects, links, true, choices.projects)
  results.push(plan.created + ' new projects', plan.matched + ' matched projects')
  if (plan.skipped) results.push(plan.skipped + ' conflicting projects skipped')
  if (choices.notes)
    for (const note of data.notes) {
      const store = useWorkspaceStore.getState()
      const id = 'claude-memory-' + note.path
      const projectId = note.projectId ? plan.targets.get(note.projectId) : undefined
      const existing = store.artifacts.find((a) => a.id === id)
      if (existing) {
        if (projectId && !existing.projectId) store.upsertArtifact({ ...existing, projectId })
        continue
      }
      const project = data.projects.find((p) => p.id === note.projectId)
      store.upsertArtifact({
        id,
        name: (project?.name || 'Claude') + ' · ' + note.name,
        type: 'memory',
        projectId,
        content: note.content,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      notes++
    }
  if (choices.connectors)
    for (const server of data.connectors) {
      const store = useMCPStore.getState()
      if (store.servers.some((s) => s.name === server.name)) continue
      store.addServer({ name: server.name, type: server.type, disabled: true })
      connectors++
    }
  if (choices.skills)
    for (const skill of data.skills) {
      if (useSkillStore.getState().skills.some((s) => s.name.toLowerCase() === skill.toLowerCase())) continue
      try {
        if (await invoke<boolean>('copy_claude_skill', { skill })) skills++
      } catch {
        failed++
      }
    }
  if (skills) await useSkillStore.getState().refreshSkills()
  results.push(notes + ' memory notes', skills + ' skills', connectors + ' disabled connectors')
  if (failed) results.push(failed + ' skills could not be copied')
  return results.join(', ') + '.'
}

// Desktop scans prefix IDs. ZIP and JSON exports can use the original Claude ID.
export function projectInput(p: Partial<CoworkProject>, local: boolean): Partial<CoworkProject> {
  const id = p.id ? String(p.id) : undefined
  return {
    id: local && id ? 'claude-project-' + id : id,
    name: typeof p.name === 'string' ? p.name : undefined,
    path: typeof p.path === 'string' ? p.path : undefined,
    instructions: typeof p.instructions === 'string' ? p.instructions : undefined,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    swarmMode: p.swarmMode,
  }
}

export function applyProjects(
  incoming: Partial<CoworkProject>[],
  links: Map<string, Set<string>>,
  local: boolean,
  include: boolean,
) {
  const current = useWorkspaceStore.getState().projects
  const rows = incoming.map((p) => projectInput(p, local))
  const plan = planProjects(current, include ? rows : [])
  const targets = new Map<string, string>()
  const sources = new Set([...incoming.map((p) => p.id).filter((v): v is string => !!v), ...links.keys()])
  for (const source of sources) {
    const key = local ? 'claude-project-' + source : String(source)
    const other = local ? String(source) : 'claude-project-' + source
    const target =
      plan.targets.get(key) ||
      plan.projects.find((p) => p.id === key || p.mergedIds?.includes(key))?.id ||
      plan.projects.find((p) => p.id === other || p.mergedIds?.includes(other))?.id
    if (!target) continue
    targets.set(source, target)
    const sessions = links.get(source)
    if (!sessions?.size) continue
    const index = plan.projects.findIndex((p) => p.id === target)
    plan.projects[index] = combineProjects(plan.projects[index], { sessionIds: [...sessions] })
  }
  if (plan.projects.some((p, i) => p !== current[i])) useWorkspaceStore.setState({ projects: plan.projects })
  return { ...plan, targets }
}
