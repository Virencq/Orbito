import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import { importLocal, prepare, importChats } from '../src/components/workspace/claudeMigration'
import { importWorkspaceFile } from '../src/components/workspace/WorkspaceLibraryPage'
import { useWorkspaceStore } from '../src/stores/workspaceStore'

const sql = new DatabaseSync(':memory:')
sql.exec(
  'CREATE TABLE sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE messages(id TEXT PRIMARY KEY,session_id TEXT,role TEXT,parts TEXT,info TEXT,created_at INTEGER)',
)
vi.mock('../src/utils/database', () => ({
  getDatabase: async () => ({
    execute: (q: string, p: any[]) => ({ rowsAffected: sql.prepare(q).run(...p).changes }),
    select: (q: string, p: any[]) => sql.prepare(q).all(...p),
  }),
}))
vi.mock('../src/stores', () => ({
  useAppStore: { getState: () => ({ sessionMessages: {}, loadFromDb: vi.fn() }) },
}))
vi.mock('../src/stores/skillStore', () => ({ useSkillStore: { getState: () => ({ skills: [] }) } }))
vi.mock('../src/stores/mcpStore', () => ({ useMCPStore: { getState: () => ({ servers: [] }) } }))

it('imports only selected categories and adds later messages without overwriting edits', async () => {
  const chat = {
    id: 'a',
    title: 'Chat',
    projectId: 'p',
    messages: [{ role: 'user', text: 'hello', uuid: 'first' }],
  }
  const scan = prepare({
    conversations: [chat],
    roots: [],
    projects: [
      { id: 'p', name: 'First' },
      { id: 'p', instructions: 'Keep short' },
    ],
    notes: [{ name: 'note', path: 'file', content: 'hello' }],
    skills: [],
    connectors: [],
    skipped: 0,
  })
  const choices = { projects: true, conversations: true, notes: false, skills: false, connectors: false }
  await importLocal(scan, choices)
  expect(useWorkspaceStore.getState().projects[0]).toMatchObject({
    name: 'First',
    instructions: 'Keep short',
    sessionIds: ['claude-a'],
  })
  expect(useWorkspaceStore.getState().artifacts).toHaveLength(0)
  useWorkspaceStore.getState().updateProject('claude-project-p', { name: 'Edited' })
  sql.exec("UPDATE sessions SET title='Edited'; UPDATE messages SET parts='edited'")
  chat.messages.push({ role: 'assistant', text: 'answer', uuid: 'second' })
  await importLocal(scan, choices)
  await importLocal(scan, choices)
  expect(sql.prepare('SELECT title FROM sessions WHERE id=?').get('claude-a')).toMatchObject({
    title: 'Edited',
  })
  expect(sql.prepare('SELECT parts FROM messages WHERE session_id=?').all('claude-a')).toMatchObject([
    { parts: 'edited' },
    { parts: expect.stringContaining('answer') },
  ])
  expect(useWorkspaceStore.getState().projects[0].name).toBe('Edited')
})
it('imports Cowork ZIP sessions as chats and skips tool results', async () => {
  const zip = new JSZip()
  zip.file(
    'claude-desktop/appdata/local-agent-mode-sessions/local_b.json',
    JSON.stringify({
      title: 'ZIP',
      messages: [
        { sender: 'human', text: 'hey' },
        { type: 'tool', content: 'private' },
      ],
    }),
  )
  const result = await importWorkspaceFile(
    new File([await zip.generateAsync({ type: 'arraybuffer' })], 'test.zip'),
  )
  expect(result).toContain('1 chats, 1 messages, 0 artifacts')
})
it('recognizes legacy index keys during incremental imports', async () => {
  await importChats([{ id: 'old', messages: [{ sender: 'human', text: 'a' }] }])
  expect(
    await importChats([
      {
        id: 'old',
        messages: [
          { uuid: 'key', sender: 'human', text: 'a' },
          { sender: 'assistant', text: 'b' },
        ],
      },
    ]),
  ).toMatchObject({ added: 0, messages: 1 })
})

it('merges local projects by normalized Windows path and remembers source IDs after rename', async () => {
  const store = useWorkspaceStore.getState()
  store.upsertProject({
    id: 'nw',
    name: 'Neway.asia',
    path: 'E:\\Neway',
    sessionId: 'primary',
    sessionIds: ['existing'],
    instructions: 'local',
    swarmMode: 'swarm',
    createdAt: 7,
    updatedAt: 9,
  })
  const scan = prepare({
    roots: [],
    projects: [{ id: 'site', name: 'Neway', path: 'e:/neway/', instructions: 'import' }],
    conversations: [{ id: 'newchat', projectId: 'site', messages: [{ role: 'user', text: 'hello' }] }],
    notes: [{ path: 'site.md', projectId: 'site', name: 'memory', content: 'note' }],
    skills: [],
    connectors: [],
    skipped: 0,
  })
  const choices = { projects: true, conversations: true, notes: true, skills: false, connectors: false }
  await importLocal(scan, choices)
  const first = useWorkspaceStore.getState().projects.find((p) => p.id === 'nw')!
  expect(first).toMatchObject({
    name: 'Neway.asia',
    path: 'E:\\Neway',
    instructions: 'local',
    swarmMode: 'swarm',
    createdAt: 7,
    sessionId: 'primary',
    sessionIds: ['existing', 'primary', 'claude-newchat'],
  })
  expect(useWorkspaceStore.getState().artifacts.find((a) => a.id === 'claude-memory-site.md')?.projectId).toBe(
    'nw',
  )
  store.updateProject('nw', { name: 'Changed', path: 'E:/new-folder' })
  await importLocal(scan, choices)
  expect(useWorkspaceStore.getState().projects.some((p) => p.id === 'claude-project-site')).toBe(false)
  expect(useWorkspaceStore.getState().projects.find((p) => p.id === 'nw')?.sessionIds).toHaveLength(3)
})

it('maps export chat links to an existing project even with a different ID', async () => {
  useWorkspaceStore.getState().upsertProject({ id: 'real', name: 'Real_View', createdAt: 1, updatedAt: 1 })
  const input = {
    projects: [{ uuid: 'ext', name: ' real-view ' }],
    conversations: [{ id: 'rv-chat', project_uuid: 'ext', messages: [{ role: 'user', text: 'imported' }] }],
  }
  const file = new File([JSON.stringify(input)], 'export.json')
  await importWorkspaceFile(file)
  await importWorkspaceFile(file)
  expect(useWorkspaceStore.getState().projects.find((p) => p.id === 'real')?.sessionIds).toEqual([
    'claude-rv-chat',
  ])
  expect(useWorkspaceStore.getState().projects.find((p) => p.id === 'ext')).toBeUndefined()
})

it('repairs a missing original prompt without duplicating or replacing imported replies', async () => {
  const { importChats } = await import('../src/components/workspace/claudeMigration')
  const chat = { id: 'repair-first-prompt', messages: [{ role: 'assistant', text: 'reply', uuid: 'reply', created_at: 1700000001 }] }
  await importChats([chat])
  await importChats([{ ...chat, initial_prompt: 'Original question' }])
  await importChats([{ ...chat, initial_prompt: 'Original question' }])
  const rows = sql.prepare('SELECT role, parts FROM messages WHERE session_id=? ORDER BY created_at, rowid').all('claude-repair-first-prompt') as { role: string; parts: string }[]
  expect(rows.map((row) => [row.role, JSON.parse(row.parts)[0].text])).toEqual([['user', 'Original question'], ['assistant', 'reply']])
})
