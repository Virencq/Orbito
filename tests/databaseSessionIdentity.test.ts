import { beforeEach, describe, expect, it, vi } from 'vitest'

const execute = vi.fn()
const select = vi.fn()
const replace = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (name: string, args: { select: boolean; query: string; values: unknown[] }) => {
    if (name === 'replace_edited_turn') return replace(args)
    expect(name).toBe('app_query')
    const run = args.select ? select : execute
    return args.values.length ? run(args.query, args.values) : run(args.query)
  },
}))

describe('database session identity', () => {
  beforeEach(() => {
    execute.mockReset()
    select.mockReset()
  })

  it('migrates existing session tables with a durable pi_id column', async () => {
    select.mockResolvedValueOnce([
      { name: 'id' },
      { name: 'title' },
      { name: 'model' },
      { name: 'created_at' },
      { name: 'updated_at' },
    ])

    const database = await import('../src/utils/database')
    await database.initDatabase()

    expect(execute).toHaveBeenCalledWith('ALTER TABLE sessions ADD COLUMN pi_id TEXT')
  })

  it('waits for a new session insert before saving its first prompt or title', async () => {
    const database = await import('../src/utils/database')
    await database.initDatabase()
    let release!: () => void
    execute.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve }))
    const creation = database.createSession('new-first-prompt', 'New Chat')
    const save = database.saveMessage('prompt', 'new-first-prompt', 'user', [], { time: { created: 123 } })
    const title = database.updateSession('new-first-prompt', { title: 'First prompt' })
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))
    expect(execute.mock.calls[0][0]).toContain('INSERT INTO sessions')
    release()
    await Promise.all([creation, save, title])
    expect(execute).toHaveBeenCalledTimes(3)
    expect(execute).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO messages'),
      ['prompt', 'new-first-prompt', 'user', '[]', JSON.stringify({ time: { created: 123 } }), 123])
    expect(execute).toHaveBeenCalledWith(expect.stringContaining('UPDATE sessions'),
      ['First prompt', expect.any(Number), 'new-first-prompt'])
  })

  it('persists and updates the backend pi session id', async () => {
    const database = await import('../src/utils/database')

    await database.createSession('ui-session', 'Chat', 'deepseek-chat', 'pi-session')
    expect(execute).toHaveBeenCalledWith(
      expect.stringContaining('pi_id'),
      ['ui-session', 'Chat', 'deepseek-chat', 'pi-session', expect.any(Number), expect.any(Number)],
    )

    execute.mockClear()
    await database.updateSession('ui-session', { pi_id: 'pi-session-2' })
    expect(execute).toHaveBeenCalledWith(
      expect.stringContaining('pi_id = ?'),
      ['pi-session-2', expect.any(Number), 'ui-session'],
    )
  })
})

it('leaves the original history intact when the edited pair cannot be saved', async () => {
  const db = await import('../src/utils/database')
  const message = (id: string, role: 'user' | 'assistant' = 'user') => ({
    info: { id, sessionID: 'session', role, time: { created: 1 } }, parts: [],
  })
  execute.mockReset()
  replace.mockReset().mockRejectedValueOnce(new Error('disk full'))
  await expect(db.saveEditedTurn('session', [message('original')], message('new'), message('answer', 'assistant')))
    .rejects.toThrow('disk full')
  expect(execute).not.toHaveBeenCalled()
  expect(replace).toHaveBeenCalledOnce()
  expect(replace).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session', previousIds: ['original'],
    rows: [expect.objectContaining({ id: 'new', role: 'user' }), expect.objectContaining({ id: 'answer', role: 'assistant' })],
  }))
})

it('restores the original prompt before an assistant-first conversation without executing it', async () => {
  const db = await import('../src/utils/database')
  execute.mockReset()
  select.mockReset().mockResolvedValueOnce([{ role: 'assistant', created_at: 100 }])
  const message = await db.restoreInitialPrompt('old-chat', 'original request')
  expect(message.info.role).toBe('user')
  expect(message.info.time.created).toBe(99)
  expect(execute).toHaveBeenCalledOnce()
  select.mockResolvedValueOnce([{ role: 'user', created_at: 99 }])
  await expect(db.restoreInitialPrompt('old-chat', 'duplicate')).rejects.toThrow('not missing')
})

it('round-trips reported per-turn usage through persisted message metadata', async () => {
  const db = await import('../src/utils/database')
  const { sessionUsage } = await import('../src/utils/tokenUsage')
  execute.mockReset().mockResolvedValue(undefined)
  const info = { id: 'answer', sessionID: 'usage-chat', role: 'assistant', time: { created: 1 }, tokens: { input: 18400, output: 0 }, contextUsed: 900 }
  await db.saveMessage('answer', 'usage-chat', 'assistant', [], info)
  const [id, session_id, role, parts, serializedInfo, created_at] = execute.mock.calls[0][1]
  select.mockResolvedValueOnce([{ id, session_id, role, parts, info: serializedInfo, created_at }])
  const restored = await db.getMessages('usage-chat')
  expect(restored[0].info.tokens).toEqual(info.tokens)
  expect(restored[0].info.contextUsed).toBe(900)
  expect(sessionUsage(restored)).toEqual({tokens: info.tokens, partial: false})
})

it('serializes a slow interrupted checkpoint before the final usage record', async () => {
  const db = await import('../src/utils/database')
  let release!: () => void
  execute.mockReset().mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  const checkpoint = db.saveMessage('turn', 'chat', 'assistant', [], { turnStatus: 'interrupted' })
  const final = db.saveMessage('turn', 'chat', 'assistant', [], { turnStatus: 'completed', tokens: { input: 10, output: 2 } })
  await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))
  release()
  await Promise.all([checkpoint, final])
  expect(execute).toHaveBeenCalledTimes(2)
  expect(JSON.parse(execute.mock.calls[1][1][4])).toEqual({ turnStatus: 'completed', tokens: { input: 10, output: 2 } })
})
