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

  it('leaves interactive project work running beyond the scheduled deadline by default', async () => {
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
        executionMode: 'automatic',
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
    expect(dispatched.prompt).toContain('Describe this image')
    expect(dispatched.images).toEqual(images)
  })

  it('skips resending unchanged session context on follow-up turns', async () => {
    let handler: ((event: any) => void) | undefined
    let reqId = 1
    listenMock.mockImplementation(async (_name: string, callback: (event: any) => void) => {
      handler = callback
      return unlistenMock
    })
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_global_instructions') return { path: '.jcode/AGENTS.md', content: 'Always be brief.' }
      if (command !== 'jcode_prompt') return undefined
      const id = reqId++
      queueMicrotask(() => handler?.({
        payload: { sessionId: 'reuse-session', event: { id, result: { stopReason: 'end_turn' } } },
      }))
      return id
    })

    const { prompt, deleteSession } = await import('../src/utils/jcodeClient')
    await prompt('reuse-session', 'hello', { systemPrompt: 'Role A', executionMode: 'swarm' })
    await prompt('reuse-session', 'second turn', { systemPrompt: 'Role A', executionMode: 'swarm' })
    await deleteSession('reuse-session')
    await prompt('reuse-session', 'third turn', { systemPrompt: 'Role A', executionMode: 'swarm' })

    const prompts = invokeMock.mock.calls
      .filter(([command]) => command === 'jcode_prompt')
      .map(([, args]) => args.prompt as string)
    expect(prompts[0]).toContain('Always be brief.')
    expect(prompts[0]).toContain('background guidance, not a new request')
    expect(prompts[0]).toContain('Do not acknowledge, summarize, or create tasks for them unless the current request asks you to.')
    expect(prompts[0]).toContain('END SAVED GLOBAL INSTRUCTIONS')
    expect(prompts[0]).toMatch(/CURRENT USER REQUEST:\nhello$/)
    expect(prompts[0]).toContain('Role A')
    expect(prompts[1]).toBe('second turn')
    expect(prompts[2]).toContain('Always be brief.')
    expect(prompts[2]).toContain('Role A')
  })

  it('sends MCP guidance once per live session and delimits changed system prompts', async () => {
    let handler: ((event: any) => void) | undefined
    let reqId = 1
    listenMock.mockImplementation(async (_name: string, callback: (event: any) => void) => {
      handler = callback
      return unlistenMock
    })
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_global_instructions') return { path: '.jcode/AGENTS.md', content: '' }
      if (command !== 'jcode_prompt') return undefined
      const id = reqId++
      queueMicrotask(() => handler?.({
        payload: { sessionId: 'mcp-dedupe', event: { id, result: { stopReason: 'end_turn' } } },
      }))
      return id
    })

    const { prompt, deleteSession } = await import('../src/utils/jcodeClient')
    await prompt('mcp-dedupe', 'list mcp tools', { systemPrompt: 'Role A' })
    await prompt('mcp-dedupe', 'check mcp server again', { systemPrompt: 'Role A' })
    await prompt('mcp-dedupe', 'check mcp tools now', { systemPrompt: 'Role B' })
    await deleteSession('mcp-dedupe')
    await prompt('mcp-dedupe', 'list mcp tools', { systemPrompt: 'Role B' })

    const prompts = invokeMock.mock.calls
      .filter(([command]) => command === 'jcode_prompt')
      .map(([, args]) => args.prompt as string)
    expect(prompts[0]).toContain('JCode native MCP management')
    expect(prompts[1]).toBe('check mcp server again')
    expect(prompts[2]).not.toContain('JCode native MCP management')
    expect(prompts[2]).toContain('Role B')
    expect(prompts[2]).toContain('CURRENT USER REQUEST:\ncheck mcp tools now')
    expect(prompts[3]).toContain('JCode native MCP management')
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
    expect(calls[0][1].prompt).toContain('built-in swarm mode')
    expect(calls[0][1].prompt).not.toContain('/effort swarm')
    expect(calls[0][1].prompt).not.toContain('bg action="list"')
    expect(calls[0][1].prompt).not.toContain('Distinguish invoices')
    invokeMock.mockClear()
    await prompt('native-test', 'Manage my business operations and verify results', { executionMode: 'automatic' })
    const automatic = invokeMock.mock.calls.filter(([name]) => name === 'jcode_prompt')
    expect(automatic).toHaveLength(1)
    expect(automatic[0][1].prompt).toContain('built-in delegation when available')
    expect(automatic[0][1].prompt).not.toContain('await-session')
    expect(automatic[0][1].prompt).not.toContain('Distinguish invoices')
    invokeMock.mockClear()
    await prompt('native-test', 'I have duplicate projects under projects', { directInput: true })
    const request = invokeMock.mock.calls.find(([name]) => name === 'jcode_prompt')?.[1]
    expect(request.prompt).toContain('Projects → Merge duplicates')
    expect(request.prompt).toContain('I have duplicate projects under projects')
    expect(request.prompt).not.toContain('one task_id per cancel call')
  })
})

describe('ACP swarm roster', () => {
  beforeEach(() => { vi.resetModules(); listenMock.mockReset() })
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
  beforeEach(() => { vi.resetModules(); listenMock.mockReset() })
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


describe('session-scoped native activity', () => {
  beforeEach(() => {
    vi.resetModules()
    listenMock.mockReset()
    invokeMock.mockReset()
    unlistenMock.mockReset()
  })

  it('uses one listener, ignores unrelated RPC completions and retains worker status/reports after the reply', async () => {
    let callback!: (event: any) => void
    listenMock.mockImplementation(async (_name: string, handler: (event: any) => void) => {
      callback = handler
      return unlistenMock
    })
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_global_instructions') return { content: '' }
      if (command === 'jcode_prompt') return 42
    })
    const client = await import('../src/utils/jcodeClient')
    const { useNativeRosters, hasActiveNativeWorkers } = await import('../src/utils/swarmRoster')
    const onText = vi.fn()
    const onSubagent = vi.fn()
    const unsubscribe = await client.subscribeStream('root', { onText, onSubagent })
    const response = client.prompt('root', 'Review three independent lanes')
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_prompt', expect.anything()))
    const send = (event: any, root = 'root') => callback({ payload: { sessionId: root, event } })
    const update = (body: any, sessionId = 'root', root = 'root') => send({ method: 'session/update', params: { sessionId, update: body } }, root)
    update({ sessionUpdate: 'subagent_update', sessionId: 'finance', title: 'Finance', state: { state: 'running' } })
    update({ sessionUpdate: 'subagent_update', sessionId: 'purchase', title: 'Purchase', state: { state: 'running' } })
    update({ sessionUpdate: 'subagent_update', sessionId: 'hr', title: 'HR', state: { state: 'running' } })
    send({ id: 99, result: { stopReason: 'end_turn' } })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Coordinator result' } })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Child must not enter coordinator chat' } }, 'finance')
    expect(onText.mock.calls).toEqual([['jcode-text', 'Coordinator result']])
    expect(onSubagent).toHaveBeenCalledTimes(3)
    expect(useNativeRosters.getState().root.workers).toHaveLength(3)
    expect(hasActiveNativeWorkers(useNativeRosters.getState().root)).toBe(true)
    send({ id: 42, result: { stopReason: 'end_turn' } })
    await expect(response).resolves.toMatchObject({
      text: '', unfinishedWorkers: 3, error: expect.stringContaining('3 unfinished worker(s)'),
    })
    invokeMock.mockClear()
    await expect(client.prompt('root', 'Do not overlap workers')).resolves.toMatchObject({
      error: expect.stringContaining('Native workers are still active'), unfinishedWorkers: 3,
    })
    expect(invokeMock).not.toHaveBeenCalledWith('jcode_prompt', expect.anything())
    unsubscribe()
    // Native idle drain continues after the foreground response/subscription.
    update({ sessionUpdate: 'subagent_update', sessionId: 'finance', state: { state: 'idle', stopReason: 'end_turn' } })
    update({ sessionUpdate: 'subagent_update', sessionId: 'purchase', state: { state: 'idle', stopReason: 'error' } })
    update({ sessionUpdate: 'notice', title: 'Message from Finance', description: 'Verified report available' })
    update({ sessionUpdate: 'notice', title: 'Message from Finance', description: 'Verified report available' })
    update({ sessionUpdate: 'subagent_update', sessionId: 'another', title: 'Other project', state: { state: 'running' } }, 'other', 'other')
    expect(onSubagent).toHaveBeenCalledTimes(3)
    const roster = useNativeRosters.getState().root
    expect(roster.workers.map(worker => [worker.name, worker.state.status])).toEqual([
      ['Finance', 'completed'], ['Purchase', 'error'], ['HR', 'running'],
    ])
    expect(roster.notices).toHaveLength(2)
    expect(roster.notices[0].name).toBe('Incomplete native delegation')
    expect(roster.notices[1].result).toBe('Verified report available')
    expect(useNativeRosters.getState().other.workers).toHaveLength(1)
    send({ method: 'session/closed', params: { reason: 'JCode ACP stream ended (exit code: 1)' } })
    expect(useNativeRosters.getState().root.connected).toBe(false)
    expect(hasActiveNativeWorkers(useNativeRosters.getState().root)).toBe(false)
    expect(useNativeRosters.getState().root.workers[2].state.status).toBe('running')
    expect(useNativeRosters.getState().root.notices.at(-1)?.result).toContain('exit code: 1')
    await client.deleteSession('root')
    expect(useNativeRosters.getState().root).toBeUndefined()
    expect(useNativeRosters.getState().other).toBeDefined()
    expect(listenMock).toHaveBeenCalledTimes(1)
    expect(unlistenMock).not.toHaveBeenCalled()
  })

  it('reconciles a missing swarm await once, preserving the failed call and not inventing reports', async () => {
    let callback!: (event: any) => void
    listenMock.mockImplementation(async (_name: string, handler: (event: any) => void) => {
      callback = handler
      return unlistenMock
    })
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_global_instructions') return { content: '' }
      if (command === 'jcode_prompt') return 42
    })
    const client = await import('../src/utils/jcodeClient')
    const { useNativeRosters } = await import('../src/utils/swarmRoster')
    const onToolResult = vi.fn()
    await client.subscribeStream('root', { onToolResult })
    const send = (event: any, root = 'root') => callback({ payload: { sessionId: root, event } })
    const update = (body: any, sessionId = 'root', root = 'root') =>
      send({ method: 'session/update', params: { sessionId, update: body } }, root)
    const failed = { sessionUpdate: 'tool_call_update', toolCallId: 'wait-1',
      title: 'Managing background tasks', status: 'failed',
      rawOutput: { error: 'Error: Task not found: await-session_maple_1798283604768_f1ee642a59388dc7-09291f0eb6c86776-1798283614819' } }

    const response = client.prompt('root', 'Work')
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_prompt', expect.anything()))
    for (const sessionId of ['finance', 'investment', 'manufacturing']) {
      update({ sessionUpdate: 'subagent_update', sessionId, state: { state: 'running' } })
    }
    update(failed)
    update({ ...failed, toolCallId: 'wait-2' })
    update({ sessionUpdate: 'subagent_update', sessionId: 'finance', state: { state: 'idle', stopReason: 'end_turn' } })
    update({ sessionUpdate: 'subagent_update', sessionId: 'investment', state: { state: 'idle', stopReason: 'end_turn' } })
    update({ sessionUpdate: 'subagent_update', sessionId: 'manufacturing', state: { state: 'idle' } })
    send({ id: 42, result: { stopReason: 'end_turn' } })
    await expect(response).resolves.toMatchObject({ error: expect.stringContaining('Native delegation could not be verified') })
    expect(onToolResult).toHaveBeenCalledWith('wait-1', 'Managing background tasks', failed)
    const roster = useNativeRosters.getState().root
    expect(roster.workers.map(worker => worker.state.status)).toEqual(['completed', 'completed', 'pending'])
    expect(roster.notices).toHaveLength(1)
    expect(roster.notices[0].name).toBe('Incomplete native delegation')
    expect(roster.notices[0].result).toContain('Worker reports remain unverified')
    expect(invokeMock.mock.calls.filter(([name]) => name === 'jcode_prompt')).toHaveLength(1)

    // A later prompt must not inherit the old failure or classify quoted errors.
    invokeMock.mockClear()
    const next = client.prompt('root', 'Next')
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_prompt', expect.anything()))
    update(failed, 'finance')
    update(failed, 'other', 'other')
    update({ ...failed, status: 'completed', rawOutput: { output: failed.rawOutput.error } })
    update({ ...failed, rawOutput: { error: 'Error: Task not found: shell-123' } })
    send({ id: 42, result: { stopReason: 'end_turn' } })
    await expect(next).resolves.toEqual({ text: '' })
    expect(useNativeRosters.getState().root.notices).toHaveLength(1)
  })

  it('keeps incomplete worker protection when a missing await arrives as ACP text', async () => {
    let callback!: (event: any) => void
    listenMock.mockImplementation(async (_name: string, handler: (event: any) => void) => {
      callback = handler
      return unlistenMock
    })
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_global_instructions') return { content: '' }
      if (command === 'jcode_prompt') return 42
    })
    const { prompt } = await import('../src/utils/jcodeClient')
    const { useNativeRosters } = await import('../src/utils/swarmRoster')
    const response = prompt('root', 'Work')
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_prompt', expect.anything()))
    const send = (event: any) => callback({ payload: { sessionId: 'root', event } })
    const update = (body: any) => send({ method: 'session/update', params: { sessionId: 'root', update: body } })
    update({ sessionUpdate: 'tool_call_update', status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'Error: Task not found: await-session_worker-123' } }] })
    update({ sessionUpdate: 'subagent_update', sessionId: 'worker', state: { state: 'running' } })
    send({ id: 42, result: { stopReason: 'end_turn' } })
    await expect(response).resolves.toMatchObject({ unfinishedWorkers: 1, error: expect.stringContaining('1 unfinished worker(s)') })
    const notices = useNativeRosters.getState().root.notices
    expect(notices).toHaveLength(1)
    expect(notices[0].name).toBe('Incomplete native delegation')
    expect(notices[0].result).toContain('Do not retry that ID')
  })

  it('reports native limits and closure details rather than asserting successful completion', async () => {
    let callback!: (event: any) => void
    listenMock.mockImplementation(async (_name: string, handler: (event: any) => void) => {
      callback = handler
      return unlistenMock
    })
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_global_instructions') return { content: '' }
      if (command === 'jcode_prompt') return 42
    })
    const { prompt } = await import('../src/utils/jcodeClient')
    const response = prompt('root', 'Work')
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_prompt', expect.anything()))
    callback({ payload: { sessionId: 'root', event: { id: 42, result: { stopReason: 'max_tokens' } } } })
    await expect(response).resolves.toMatchObject({ error: expect.stringContaining('max_tokens') })
    invokeMock.mockClear()
    const next = prompt('root', 'Resume')
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_prompt', expect.anything()))
    callback({ payload: { sessionId: 'root', event: { method: 'session/closed', params: { reason: 'ACP stderr: 50 bytes' } } } })
    await expect(next).resolves.toMatchObject({ error: expect.stringContaining('ACP stderr: 50 bytes') })
  })

  it('retires prewarmed sessions after changing the model without closing claimed sessions', async () => {
    const client = await import('../src/utils/jcodeClient')
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_start_session') return 'old-route'
      if (command === 'jcode_set_active_model') return { activeModel: 'proxy/new' }
    })
    client.prepareProjectSession('project-A', '/project')
    await client.setActiveModel('proxy', 'new')
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_close_session', { sessionId: 'old-route' }))
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'jcode_start_session') return 'new-route'
      if (command === 'jcode_set_model_effort') return { activeModel: 'proxy/new' }
    })
    client.prepareProjectSession('project-B', '/other')
    expect(await client.takeProjectSession('project-B', '/other')).toEqual({ id: 'new-route' })
    await client.setModelEffort('proxy', 'new', 'medium')
    expect(invokeMock).not.toHaveBeenCalledWith('jcode_close_session', { sessionId: 'new-route' })
  })
})


it.each([
  { status: 'completed', expectError: true },
  { status: 'failed', expectError: false },
  { status: 'denied', expectError: false },
  { status: 'pending', expectError: true },
  { rawOutput: 'Error: refused', expectError: false },
  { rawOutput: { output: 'Error: unavailable' }, expectError: false },
  { content: [{ content: { text: 'Error: denied' } }], expectError: false },
  { rawOutput: 'Result includes Error: example', expectError: true },
])('handles spawn status $status without closing a live session', async ({ expectError, ...resultFields }) => {
  vi.resetModules()
  let callback!: (event: any) => void
  listenMock.mockReset().mockImplementation(async (_name: string, handler: (event: any) => void) => {
    callback = handler
    return unlistenMock
  })
  invokeMock.mockReset().mockImplementation(async (command: string) => {
    if (command === 'jcode_read_global_instructions') return { content: '' }
    if (command === 'jcode_prompt') return 42
  })
  const { prompt } = await import('../src/utils/jcodeClient')
  const response = prompt('root', 'Audit independently', { executionMode: 'swarm' })
  await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_prompt', expect.anything()))
  const update = (body: any, sessionId = 'root') => callback({ payload: {
    sessionId: 'root', event: { method: 'session/update', params: { sessionId, update: body } },
  } })
  update({ sessionUpdate: 'tool_call', toolCallId: 's1', title: 'Coordinating agents' })
  update({ sessionUpdate: 'tool_call_update', toolCallId: 's1', rawInput: { action: 'SPAWN' }, ...resultFields })
  callback({ payload: { sessionId: 'root', event: { id: 42, result: { stopReason: 'end_turn' } } } })
  const result = await response
  expect(Boolean(result.error)).toBe(expectError)
  if (expectError) expect(result.sessionUsable).toBe(true)
  expect(invokeMock).not.toHaveBeenCalledWith('jcode_close_session', expect.anything())
})

it.each(['other', undefined, ''])('ignores worker identities outside the coordinator scope (%s)', async sessionId => {
  vi.resetModules()
  let callback!: (event: any) => void
  listenMock.mockReset().mockImplementation(async (_name: string, handler: (event: any) => void) => {
    callback = handler
    return unlistenMock
  })
  invokeMock.mockReset().mockImplementation(async (command: string) => {
    if (command === 'jcode_read_global_instructions') return { content: '' }
    if (command === 'jcode_prompt') return 42
  })
  const { prompt } = await import('../src/utils/jcodeClient')
  const { useNativeRosters } = await import('../src/utils/swarmRoster')
  const response = prompt('root', 'Work')
  await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_prompt', expect.anything()))
  callback({ payload: { sessionId: 'root', event: { method: 'session/update', params: {
    sessionId, update: { sessionUpdate: 'subagent_update', sessionId: 'foreign-worker', state: { state: 'running' } },
  } } } })
  callback({ payload: { sessionId: 'root', event: { id: 42, result: { stopReason: 'end_turn' } } } })
  await expect(response).resolves.toEqual({ text: '' })
  expect(useNativeRosters.getState().root?.workers ?? []).toHaveLength(0)
})

it('does not accept a spawn request as a confirmed native worker', async () => {
  vi.resetModules()
  let callback!: (event: any) => void
  listenMock.mockReset().mockImplementation(async (_name: string, handler: (event: any) => void) => {
    callback = handler
    return unlistenMock
  })
  invokeMock.mockReset().mockImplementation(async (command: string) => {
    if (command === 'jcode_read_global_instructions') return { content: '' }
    if (command === 'jcode_prompt') return 42
  })
  const { prompt } = await import('../src/utils/jcodeClient')
  const response = prompt('root', 'Audit independently', { executionMode: 'swarm' })
  await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_prompt', expect.anything()))
  callback({ payload: { sessionId: 'root', event: { method: 'session/update', params: {
    sessionId: 'root', update: { sessionUpdate: 'tool_call', title: 'Coordinating agents', rawInput: { action: 'spawn' } },
  } } } })
  callback({ payload: { sessionId: 'root', event: { id: 42, result: { stopReason: 'end_turn' } } } })
  await expect(response).resolves.toMatchObject({ error: expect.stringContaining('no native worker identity') })
})

it.each([
  { second: 'completed', stopReason: 'end_turn', expected: '2 spawn requests' },
  { second: 'denied', stopReason: 'end_turn', expected: '' },
  { second: 'denied', stopReason: 'max_tokens', expected: 'token limit' },
])('checks distinct workers and their final state ($second, $stopReason)', async ({ second, stopReason, expected }) => {
  vi.resetModules()
  let callback!: (event: any) => void
  listenMock.mockReset().mockImplementation(async (_name, handler) => {
    callback = handler
    return unlistenMock
  })
  invokeMock.mockReset().mockImplementation(async command => command === 'jcode_prompt' ? 42 : { content: '' })
  const { prompt } = await import('../src/utils/jcodeClient')
  const { useNativeRosters } = await import('../src/utils/swarmRoster')
  const response = prompt('root', 'Audit')
  await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_prompt', expect.anything()))
  const send = (event: any) => callback({ payload: { sessionId: 'root', event } })
  const update = (body: any) => send({ method: 'session/update', params: { sessionId: 'root', update: body } })
  for (const id of [1, 2]) {
    update({ type: 'tool_call', toolCallId: id, name: 'spawn_agent' })
    update({ type: 'tool_call_update', toolCallId: id, status: id === 1 ? 'completed' : second })
  }
  update({ type: 'subagent_update', sessionId: 'one', state: { state: 'running' } })
  update({ type: 'subagent_update', sessionId: 'one', state: { state: 'idle', stopReason } })
  send({ id: 42, result: { stopReason: 'end_turn' } })
  const result = await response
  if (expected) expect(result).toMatchObject({ sessionUsable: true, error: expect.stringContaining(expected) })
  else expect(result.error).toBeUndefined()
  expect(useNativeRosters.getState().root.workers[0].state.status)
    .toBe(stopReason === 'max_tokens' ? 'error' : 'completed')
})

it('uses only the matching prompt final usage and treats live context as a separate snapshot', async () => {
  vi.resetModules()
  let emit: (event: any) => void = () => {}
  listenMock.mockImplementation(async (_name: string, callback: (event: any) => void) => {
    emit = event => callback({ payload: { sessionId: 'usage-root', event } })
    return unlistenMock
  })
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'jcode_read_global_instructions') return { content: '' }
    if (command !== 'jcode_prompt') return undefined
    for (const [sessionId, used] of [['usage-root', 120], ['child', 999], ['usage-root', 80], ['usage-root', -1]]) {
      emit({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used } } })
    }
    emit({ id: 41, result: { stopReason: 'end_turn', usage: { inputTokens: 999, outputTokens: 999 } } })
    emit({ id: 42, result: { stopReason: 'end_turn', usage: { inputTokens: 18400, outputTokens: 1200 } } })
    return 42
  })
  const { prompt, subscribeStream } = await import('../src/utils/jcodeClient')
  const onUsage = vi.fn()
  const unsubscribe = await subscribeStream('usage-root', { onUsage })
  await expect(prompt('usage-root', 'work')).resolves.toEqual({ text: '', tokens: { input: 18400, output: 1200 } })
  expect(onUsage.mock.calls).toEqual([[120], [80]])
  unsubscribe()
})

it('cancels a looping coordinator once, retaining partial output without replay', async () => {
  vi.resetModules()
  invokeMock.mockReset()
  let emit: (event: any) => void = () => {}
  listenMock.mockImplementation(async (_name, callback) => {
    emit = event => callback({ payload: { sessionId: 'guard', event } })
    return unlistenMock
  })
  const cycle = 'Let me check the dashboard log:Let me check the dashboard status:Let me check the dashboard port:'
  invokeMock.mockImplementation(async command => {
    if (command === 'jcode_read_global_instructions') return { content: '' }
    if (command !== 'jcode_prompt') return
    const send = (text: string) => emit({ method: 'session/update', params: {
      sessionId: 'guard', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    } })
    send('Found two records. ')
    for (let i = 0; i < 8; i++) {
      send(cycle)
      emit({ method: 'session/update', params: { sessionId: 'guard',
        update: { sessionUpdate: 'tool_call', toolCallId: String(i), title: 'Read' } } })
    }
    expect(invokeMock).not.toHaveBeenCalledWith('jcode_cancel', expect.anything())
    for (const ch of cycle.repeat(7)) {
      send(ch)
      emit({ method: 'session/update', params: { sessionId: 'guard',
        update: { sessionUpdate: 'tool_call_update', toolCallId: '7', status: 'in_progress' } } })
    }
    emit({ id: 42, result: { stopReason: 'end_turn' } })
    return 42
  })
  const client = await import('../src/utils/jcodeClient')
  const onText = vi.fn()
  const unsubscribe = await client.subscribeStream('guard', { onText })
  const result = await client.prompt('guard', 'Find suppliers', { guardNarration: true })
  expect(result.error).toContain('Repeated narration')
  expect(result.cancellationRequested).toBe(true)
  expect(onText).toHaveBeenCalledWith('jcode-text', 'Found two records. ')
  await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('jcode_close_session', { sessionId: 'guard' }))
  for (const name of ['jcode_prompt', 'jcode_cancel', 'jcode_close_session']) {
    expect(invokeMock.mock.calls.filter(([command]) => command === name)).toHaveLength(1)
  }
  unsubscribe()
})

it('reports repeated distinct tool failures once without replaying the prompt', async () => {
  vi.resetModules()
  invokeMock.mockReset()
  let emit: (event: any) => void = () => {}
  listenMock.mockImplementation(async (_name, callback) => {
    emit = event => callback({ payload: { sessionId: 'failure-guard', event } })
    return unlistenMock
  })
  invokeMock.mockImplementation(async command => {
    if (command === 'jcode_read_global_instructions') return { content: '' }
    if (command !== 'jcode_prompt') return
    for (let i = 0; i < 4; i++) {
      const update = (value: object) => emit({ method: 'session/update', params: { sessionId: 'failure-guard', update: value } })
      update({ sessionUpdate: 'tool_call', toolCallId: String(i), title: 'Dashboard' })
      update({ sessionUpdate: 'tool_call_update', toolCallId: String(i), status: 'failed', error: 'Unavailable' })
      update({ sessionUpdate: 'tool_call_update', toolCallId: String(i), status: 'failed', error: 'Unavailable' })
    }
    emit({ id: 42, result: { stopReason: 'end_turn' } })
    return 42
  })
  const client = await import('../src/utils/jcodeClient')
  const onNotice = vi.fn()
  const unsubscribe = await client.subscribeStream('failure-guard', { onNotice })
  await expect(client.prompt('failure-guard', 'Read dashboard')).resolves.toMatchObject({ text: '' })
  expect(onNotice).toHaveBeenCalledOnce()
  expect(onNotice).toHaveBeenCalledWith(expect.objectContaining({ title: 'Repeated tool failure' }))
  expect(invokeMock.mock.calls.filter(([command]) => command === 'jcode_prompt')).toHaveLength(1)
  expect(invokeMock).not.toHaveBeenCalledWith('jcode_cancel', expect.anything())
  unsubscribe()
})
