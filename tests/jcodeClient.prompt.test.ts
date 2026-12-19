import { beforeEach, describe, expect, it, vi } from 'vitest'

const { listenMock, invokeMock, unlistenMock } = vi.hoisted(() => ({
  listenMock: vi.fn(),
  invokeMock: vi.fn(),
  unlistenMock: vi.fn(),
}))

vi.mock('@tauri-apps/api/event', () => ({ listen: listenMock }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))

describe('JCode prompt event lifecycle', () => {
  beforeEach(() => {
    vi.resetModules()
    listenMock.mockReset()
    invokeMock.mockReset()
    unlistenMock.mockReset()
  })

  it('returns an error when the event listener cannot be installed', async () => {
    invokeMock.mockResolvedValueOnce({ path: '.jcode/AGENTS.md', content: '' })
    listenMock.mockRejectedValueOnce(new Error('event bridge unavailable'))
    const { prompt } = await import('../src/utils/jcodeClient')

    await expect(prompt('acp-session', 'hello')).resolves.toMatchObject({
      text: '',
      error: 'event bridge unavailable',
    })
    expect(invokeMock).not.toHaveBeenCalledWith('jcode_prompt', expect.anything())
  })

  it('subscribes before prompting and retains the shared listener after completion', async () => {
    const order: string[] = []
    let handler: ((event: any) => void) | undefined
    listenMock.mockImplementation(async (_name: string, callback: (event: any) => void) => {
      order.push('listen')
      handler = callback
      return unlistenMock
    })
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_global_instructions') return { path: '.jcode/AGENTS.md', content: '' }
      if (command !== 'jcode_prompt') return undefined
      order.push('invoke')
      handler?.({
        payload: {
          sessionId: 'acp-session',
          event: { id: 42, result: { stopReason: 'end_turn' } },
        },
      })
      return 42
    })

    const { prompt } = await import('../src/utils/jcodeClient')
    await expect(prompt('acp-session', 'hello')).resolves.toMatchObject({ text: '' })

    expect(order).toEqual(['listen', 'invoke'])
    const dispatched = invokeMock.mock.calls.find(([command]) => command === 'jcode_prompt')?.[1]
    expect(dispatched.sessionId).toBe('acp-session')
    expect(dispatched.prompt).toContain('ORBITO COMMUNICATION STYLE')
    expect(dispatched.prompt).toContain('Keep user-facing responses concise and outcome-oriented')
    expect(dispatched.prompt).toContain('hello')
    expect(unlistenMock).not.toHaveBeenCalled()
  })

  it('requests native cancellation and closes a dispatched session on abort', async () => {
    const controller = new AbortController()
    listenMock.mockResolvedValue(unlistenMock)
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_global_instructions') return { content: '' }
      if (command === 'jcode_prompt') controller.abort()
    })
    const { prompt } = await import('../src/utils/jcodeClient')
    await expect(prompt('abort-test', 'work', { signal: controller.signal })).resolves.toMatchObject({ error: 'Cancelled' })
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_close_session', { sessionId: 'abort-test' }))
    expect(invokeMock).toHaveBeenCalledWith('jcode_cancel', { sessionId: 'abort-test' })
  })

  it('bounds a dispatched prompt even when dispatch never resolves', async () => {
    listenMock.mockResolvedValue(unlistenMock)
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_global_instructions') return { content: '' }
      if (command === 'jcode_prompt') return new Promise(() => {})
    })
    const { prompt } = await import('../src/utils/jcodeClient')
    await expect(prompt('deadline-test', 'work', { executionTimeoutMs: 10 })).resolves.toMatchObject({ error: expect.stringContaining('deadline reached') })
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_close_session', { sessionId: 'deadline-test' }))
  })

  it('leaves interactive project work running beyond the scheduled deadline when disabled', async () => {
    vi.useFakeTimers()
    try {
      let handler: ((event: any) => void) | undefined
      listenMock.mockImplementation(async (_name: string, callback: (event: any) => void) => {
        handler = callback
        return unlistenMock
      })
      invokeMock.mockImplementation(async (command: string) => {
        if (command === 'jcode_read_global_instructions') return { content: '' }
        if (command === 'jcode_prompt') return 42
      })
      const { prompt } = await import('../src/utils/jcodeClient')
      const result = prompt('interactive-project', 'work', {
        executionMode: 'automatic', executionTimeoutMs: 0,
      })
      await vi.advanceTimersByTimeAsync(16 * 60_000)
      expect(invokeMock).toHaveBeenCalledWith('jcode_prompt', expect.anything())
      expect(invokeMock).not.toHaveBeenCalledWith('jcode_cancel', { sessionId: 'interactive-project' })
      expect(invokeMock).not.toHaveBeenCalledWith('jcode_close_session', { sessionId: 'interactive-project' })
      handler?.({ payload: {
        sessionId: 'interactive-project',
        event: { id: 42, result: { stopReason: 'end_turn' } },
      } })
      await expect(result).resolves.toEqual({ text: '' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwards image attachments to the ACP bridge', async () => {
    let handler: ((event: any) => void) | undefined
    listenMock.mockImplementation(async (_name: string, callback: (event: any) => void) => {
      handler = callback
      return unlistenMock
    })
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_global_instructions') return { path: '.jcode/AGENTS.md', content: '' }
      if (command !== 'jcode_prompt') return undefined
      handler?.({
        payload: {
          sessionId: 'acp-session',
          event: { id: 42, result: { stopReason: 'end_turn' } },
        },
      })
      return 42
    })

    const { prompt } = await import('../src/utils/jcodeClient')
    const images = [{ data: 'ZmFrZQ==', mimeType: 'image/png' }]
    await prompt('acp-session', 'Describe this image', { images })

    const dispatched = invokeMock.mock.calls.find(([command]) => command === 'jcode_prompt')?.[1]
    expect(dispatched.sessionId).toBe('acp-session')
    expect(dispatched.prompt).toContain('ORBITO COMMUNICATION STYLE')
    expect(dispatched.prompt).toContain('Describe this image')
    expect(dispatched.images).toEqual(images)
  })

  it('resolves with an error when the ACP session closes before completion', async () => {
    let handler: ((event: any) => void) | undefined
    listenMock.mockImplementation(async (_name: string, callback: (event: any) => void) => {
      handler = callback
      return unlistenMock
    })
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_global_instructions') return { path: '.jcode/AGENTS.md', content: '' }
      if (command !== 'jcode_prompt') return undefined
      handler?.({
        payload: {
          sessionId: 'acp-session',
          event: { method: 'session/closed' },
        },
      })
      return 42
    })

    const { prompt } = await import('../src/utils/jcodeClient')
    await expect(prompt('acp-session', 'hello')).resolves.toMatchObject({
      text: '',
      error: 'JCode ACP session closed before the prompt completed.',
    })
    expect(unlistenMock).not.toHaveBeenCalled()
  })
})


describe('JCode stream visibility', () => {
  beforeEach(() => {
    vi.resetModules()
    listenMock.mockReset()
    invokeMock.mockReset()
    unlistenMock.mockReset()
  })

  it('does not expose internal thought chunks but keeps assistant text and tool activity', async () => {
    let handler: ((event: any) => void) | undefined
    listenMock.mockImplementation(async (_name: string, callback: (event: any) => void) => {
      handler = callback
      return unlistenMock
    })

    const { subscribeStream } = await import('../src/utils/jcodeClient')
    const onText = vi.fn()
    const onThinking = vi.fn()
    const onToolCall = vi.fn()

    await subscribeStream('acp-session', { onText, onThinking, onToolCall })

    handler?.({ payload: { sessionId: 'acp-session', event: {
      method: 'session/update',
      params: { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Let me think through this step by step.' } } },
    } } })
    handler?.({ payload: { sessionId: 'acp-session', event: {
      method: 'session/update',
      params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'I found the issue.' } } },
    } } })
    handler?.({ payload: { sessionId: 'acp-session', event: {
      method: 'session/update',
      params: { update: { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'Read file', rawInput: {} } },
    } } })

    expect(onThinking).not.toHaveBeenCalled()
    expect(onText).toHaveBeenCalledWith('jcode-text', 'I found the issue.')
    expect(onToolCall).toHaveBeenCalledWith('tool-1', 'Read file', {})
  })
})

describe('transparent JCode requests', () => {
  beforeEach(async () => {
    vi.resetModules()
    listenMock.mockReset()
    invokeMock.mockReset()
    unlistenMock.mockReset()
    const { invalidateGlobalInstructionsCache } = await import('../src/utils/jcodeClient')
    invalidateGlobalInstructionsCache()
  })

  it('passes ordinary input verbatim and uses native delegation in one prompt', async () => {
    let handler: ((event: any) => void) | undefined
    listenMock.mockImplementation(async (_name: string, callback: (event: any) => void) => {
      handler = callback
      return unlistenMock
    })
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_global_instructions') return { path: '.jcode/AGENTS.md', content: '' }
      if (command === 'jcode_prompt') handler?.({
        payload: { sessionId: 'native-test', event: { id: 42, result: { stopReason: 'end_turn' } } },
      })
      return 42
    })
    const { prompt } = await import('../src/utils/jcodeClient')
    await prompt('native-test', 'Explain motors', { directInput: true })
    expect(invokeMock).toHaveBeenCalledWith('jcode_prompt', { sessionId: 'native-test', prompt: 'Explain motors' })
    invokeMock.mockClear()
    await prompt('native-test', 'Review the project', { executionMode: 'swarm' })
    const calls = invokeMock.mock.calls.filter(([name]) => name === 'jcode_prompt')
    expect(calls).toHaveLength(1)
    expect(calls[0][1].prompt).toContain('one spawn call per worker')
    expect(calls[0][1].prompt).toContain('Reassign suitable idle workers')
    expect(calls[0][1].prompt).toContain('Preserve read-only constraints')
    expect(calls[0][1].prompt).toContain('tasks is an array of strings')
    expect(calls[0][1].prompt).toContain('dispatch workers immediately')
    expect(calls[0][1].prompt).toContain('one swarm await_members request')
    expect(calls[0][1].prompt).toContain('not repeated status polling')
    expect(calls[0][1].prompt).not.toContain('/effort swarm')
    expect(calls[0][1].prompt).toContain('bg action="list" status_filter="running" session_only=true')
    expect(calls[0][1].prompt).toContain('Never retry a missing ID')
    expect(calls[0][1].prompt).toContain('exact task_id')
    expect(calls[0][1].prompt).toContain('one task_id per cancel call')
    expect(calls[0][1].prompt).toContain('JSON numbers (100)')
    invokeMock.mockClear()
    await prompt('native-test', 'Manage my business operations and verify results', { executionMode: 'automatic' })
    const automatic = invokeMock.mock.calls.filter(([name]) => name === 'jcode_prompt')
    expect(automatic).toHaveLength(1)
    expect(automatic[0][1].prompt).toContain('Do not wait for the user to request delegation')
    expect(automatic[0][1].prompt).toContain('before reading their assigned files yourself')
    expect(automatic[0][1].prompt).toContain('"action":"spawn"')
    expect(automatic[0][1].prompt).toContain('retry once with corrected arguments')
    expect(automatic[0][1].prompt).toContain('Do not stop at a menu of routine next steps')
    expect(automatic[0][1].prompt).toContain('Never expand scope')
    invokeMock.mockClear()
    await prompt('native-test', 'I have duplicate projects under projects', { directInput: true })
    const request = invokeMock.mock.calls.find(([name]) => name === 'jcode_prompt')?.[1]
    expect(request.prompt).toContain('Projects → Merge duplicates')
    expect(request.prompt).toContain('one task_id per cancel call')
    expect(request.prompt).toContain('I have duplicate projects under projects')
  })
})

describe('ACP swarm roster', () => {
  it('routes actual child session updates separately from assistant text', async () => {
    let callback: ((event: any) => void) | undefined
    listenMock.mockImplementation(async (_name: string, handler: (event: any) => void) => {
      callback = handler
      return unlistenMock
    })
    const { subscribeStream } = await import('../src/utils/jcodeClient')
    const onSubagent = vi.fn()
    const onText = vi.fn()
    await subscribeStream('root', { onSubagent, onText })
    const update = { sessionUpdate: 'subagent_update', sessionId: 'worker-1', title: 'PWM audit', state: { state: 'running' } }
    callback?.({ payload: { sessionId: 'root', event: { method: 'session/update', params: { sessionId: 'root', update } } } })
    expect(onSubagent).toHaveBeenCalledWith(update)
    expect(onText).not.toHaveBeenCalled()
  })
})

describe('prepared project sessions', () => {
  it('claims a matching process once and closes abandoned processes', async () => {
    const client = await import('../src/utils/jcodeClient')
    invokeMock.mockReset().mockResolvedValueOnce('unused').mockResolvedValueOnce('claimed')
    client.prepareProjectSession('A', '/a')
    client.prepareProjectSession('B', '/b')
    expect(await client.takeProjectSession('B', '/b')).toEqual({ id: 'claimed' })
    client.releasePreparedSession('B')
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_close_session', { sessionId: 'unused' }))
    expect(invokeMock).not.toHaveBeenCalledWith('jcode_close_session', { sessionId: 'claimed' })
  })

  it('does not dispatch a prompt cancelled during preparation', async () => {
    const client = await import('../src/utils/jcodeClient')
    invokeMock.mockReset().mockResolvedValue({ content: '' })
    listenMock.mockReset().mockResolvedValue(unlistenMock)
    const controller = new AbortController()
    controller.abort()
    const result = await client.prompt('local', 'hello', { signal: controller.signal })
    expect(result.error).toBe('Cancelled')
    expect(invokeMock).not.toHaveBeenCalledWith('jcode_prompt', expect.anything())
  })
})

describe('ACP runtime notices', () => {
  it('routes a background notice to activity, not assistant answer text', async () => {
    let callback: ((event: any) => void) | undefined
    listenMock.mockImplementation(async (_name: string, handler: (event: any) => void) => {
      callback = handler
      return unlistenMock
    })
    const { subscribeStream } = await import('../src/utils/jcodeClient')
    const onNotice = vi.fn()
    const onText = vi.fn()
    await subscribeStream('root', { onNotice, onText })
    const update = { sessionUpdate: 'notice', severity: 'info', title: 'Background task', description: 'Worker finished' }
    callback?.({ payload: { sessionId: 'root', event: { method: 'session/update', params: { sessionId: 'root', update } } } })
    expect(onNotice).toHaveBeenCalledWith(update)
    expect(onText).not.toHaveBeenCalled()
  })
})
