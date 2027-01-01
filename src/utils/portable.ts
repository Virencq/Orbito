import { getDatabase } from './database'
import { useAppStore } from '../stores/appStore'
import { useTaskStore } from '../stores/taskStore'
import { useOperations } from './operations'

const encoder = new TextEncoder()
const signature = encoder.encode('ORBITO01')
async function key(password: string, salt: Uint8Array<ArrayBuffer>) {
  if (password.length < 12) throw Error('Use a passphrase of at least 12 characters.')
  const raw = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    raw,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}
export async function seal(data: unknown, password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16)),
    iv = crypto.getRandomValues(new Uint8Array(12))
  const payload = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await key(password, salt),
    encoder.encode(JSON.stringify(data)),
  )
  return new Blob([signature, salt, iv, payload])
}
export async function unlock(bytes: ArrayBuffer, password: string) {
  const data = new Uint8Array(bytes)
  if (!signature.every((v, i) => v === data[i])) throw Error('Unknown backup format.')
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: data.slice(24, 36) },
    await key(password, data.slice(8, 24)),
    data.slice(36),
  )
  return JSON.parse(new TextDecoder().decode(plain))
}
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
const groups = {
  Projects: ['cowork-workspace-library', 'orbito-operations-v1'],
  Agents: ['snotra-agents', 'snotra-skill-storage'],
  Schedules: ['cowork-scheduled-tasks-v1', 'cowork-scheduled-task-outputs-v1'],
  Conversations: [],
}
export const categories = Object.keys(groups) as (keyof typeof groups)[]
export async function backup(password: string, selected: typeof categories) {
  const data: Record<string, unknown> = {}
  for (const group of selected)
    for (const name of groups[group]) data[name] = JSON.parse(localStorage.getItem(name) ?? 'null')
  if (selected.includes('Conversations')) {
    const db = await getDatabase()
    data.sessions = await db.select('SELECT id,title,model,created_at,updated_at FROM sessions')
    data.messages = await db.select('SELECT * FROM messages')
    data.codeIds = JSON.parse(localStorage.getItem('snotra-storage') ?? '{}').state?.codeSessionIds ?? []
  }
  download(await seal(data, password), 'Orbito-' + new Date().toISOString().slice(0, 10) + '.orbito')
}
export async function importBackup(file: File, password: string, selected: typeof categories) {
  const data = await unlock(await file.arrayBuffer(), password)
  const active = () =>
    useTaskStore.getState().tasks.some((t) => t.lastStatus === 'running' || t.pendingToolApproval)
  if (active() || Object.values(useAppStore.getState().streamingMessage).some((m) => m.isStreaming))
    throw Error('Finish active chats and runs before importing.')
  if (
    !window.confirm(
      'Restore only from your own trusted backup. Add missing records, keep existing IDs, pause scheduling and reload Orbito?',
    )
  )
    return
  useOperations.setState({ paused: true })
  const read = (name: string) => JSON.parse(localStorage.getItem(name) ?? 'null')
  const writes = new Map<string, string>()
  function merge(current: any[] = [], incoming: any[] = []) {
    const ids = new Set(current.map((r) => r.id))
    return [...current, ...incoming.filter((r) => typeof r.id === 'string' && !ids.has(r.id))]
  }
  for (const group of selected)
    for (const name of groups[group]) {
      const item = data[name]
      if (!item) continue
      const old = read(name)
      if (name === 'cowork-scheduled-tasks-v1') {
        const previous = Array.isArray(old) ? { tasks: old, outputs: read('cowork-scheduled-task-outputs-v1') ?? {} } : old ?? { tasks: [], outputs: {} }
        const incoming = Array.isArray(item) ? { tasks: item, outputs: data['cowork-scheduled-task-outputs-v1'] ?? {} } : item
        writes.set(name, JSON.stringify({
          tasks: merge(previous.tasks, (incoming.tasks ?? []).map((t: object) => ({
            ...t, enabled: false, lastStatus: 'cancelled', pendingToolApproval: undefined, nextRunAt: null,
          }))),
          outputs: { ...incoming.outputs, ...previous.outputs },
        }))
      } else if (name === 'cowork-scheduled-task-outputs-v1') {
        // Legacy backups can contain only the outputs key.
        if (!data['cowork-scheduled-tasks-v1']) {
          const snapshot = read('cowork-scheduled-tasks-v1')
          writes.set('cowork-scheduled-tasks-v1', JSON.stringify({
            tasks: Array.isArray(snapshot) ? snapshot : snapshot?.tasks ?? [],
            outputs: { ...item, ...(Array.isArray(snapshot) ? old : snapshot?.outputs) },
          }))
        }
      } else {
        const state = old?.state ?? {}
        for (const field of ['agents', 'notes', 'codeProjects', 'projects', 'artifacts']) {
          if (item.state[field]) state[field] = merge(state[field], item.state[field])
        }
        for (const field of ['policies', 'skillPrefs'])
          if (item.state[field]) state[field] = { ...item.state[field], ...state[field] }
        if (name === 'orbito-operations-v1') state.paused = true
        if (name === 'snotra-agents' && !state.userProfile) state.userProfile = item.state.userProfile
        writes.set(name, JSON.stringify({ state, version: old?.version ?? item.version }))
      }
    }
  let rollback: (() => Promise<unknown>) | undefined
  if (selected.includes('Conversations') && Array.isArray(data.sessions) && Array.isArray(data.messages)) {
    const db = await getDatabase()
    const existing = new Set((await db.select<{ id: string }[]>('SELECT id FROM sessions')).map((s) => s.id))
    const sessions = data.sessions.filter((s: any) => !existing.has(s.id))
    const added = new Set(sessions.map((s: any) => s.id))
    const messages = data.messages.filter((m: any) => added.has(m.session_id))
    const store = read('snotra-storage') ?? { state: {}, version: 7 }
    store.state.codeSessionIds = [
      ...new Set([
        ...(store.state.codeSessionIds ?? []),
        ...(data.codeIds ?? []).filter((id: string) => added.has(id)),
      ]),
    ]
    writes.set('snotra-storage', JSON.stringify(store))
    await db.execute(
      "INSERT INTO sessions(id,title,model,created_at,updated_at) SELECT value->>'id',value->>'title',value->>'model',value->>'created_at',value->>'updated_at' FROM json_each(?)",
      [JSON.stringify(sessions)],
    )
    rollback = () =>
      db.execute("DELETE FROM sessions WHERE id IN (SELECT value->>'id' FROM json_each(?))", [
        JSON.stringify(sessions),
      ])
    try {
      await db.execute(
        "INSERT INTO messages(id,session_id,role,parts,info,created_at) SELECT value->>'id',value->>'session_id',value->>'role',value->>'parts',value->>'info',value->>'created_at' FROM json_each(?)",
        [JSON.stringify(messages)],
      )
    } catch (e) {
      await db.execute("DELETE FROM sessions WHERE id IN (SELECT value->>'id' FROM json_each(?))", [
        JSON.stringify(sessions),
      ])
      throw e
    }
  }
  const before = new Map([...writes.keys()].map((k) => [k, localStorage.getItem(k)]))
  try {
    for (const [k, v] of writes) localStorage.setItem(k, v)
  } catch (e) {
    await rollback?.()
    for (const [k, v] of before)
      if (v === null) localStorage.removeItem(k)
      else localStorage.setItem(k, v)
    throw e
  }
  location.reload()
}

// A disconnected, script-free mobile view. Never include prompts or outputs.
export function statusPage(rows: { name: string; lastStatus: string; nextRunAt: number | null }[], now: Date) {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
  <title>Orbito status</title><style>body{max-width:40rem;margin:auto;padding:18px;font:16px system-ui;background:#191918;color:#faf6ef}article{border-bottom:1px solid #46433f;padding:16px 0;overflow-wrap:anywhere}b{display:block}time{color:#aaa}span{color:#ffae74}</style>
  <h1>Orbito</h1><time>Snapshot · ${esc(now.toLocaleString())}</time>
  ${rows.map((t) => `<article><b>${esc(t.name)}</b><span>${esc(t.lastStatus.replace(/_/g, ' '))}</span>${t.nextRunAt ? ' · ' + esc(new Date(t.nextRunAt).toLocaleString()) : ''}</article>`).join('')}</html>`
}
