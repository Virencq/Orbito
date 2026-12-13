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
