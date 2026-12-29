import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useMCPStore } from '../../src/stores/mcpStore'

// The alias in vitest.config.ts resolves @tauri-apps/api/core to
// tests/mocks/tauri-api-core.ts, which exports a vi.fn() `invoke`.
// Re-import it here so we can configure its return values for each test.
import { invoke } from '@tauri-apps/api/core'

beforeEach(() => {
  // Reset the store to defaults for each test
  useMCPStore.setState({
    servers: [],
    serverStatuses: {},
  })
  vi.clearAllMocks()
})

describe('mcpStore', () => {
  it('starts with an empty server list', () => {
    const state = useMCPStore.getState()
    expect(state.servers).toEqual([])
    expect(state.serverStatuses).toEqual({})
  })

  it('adds a server config', () => {
    useMCPStore.getState().addServer({
      name: 'my-server',
      type: 'stdio',
      command: 'node',
      args: ['server.mjs'],
    })

    const servers = useMCPStore.getState().servers
    expect(servers).toHaveLength(1)
    expect(servers[0].name).toBe('my-server')
    expect(servers[0].command).toBe('node')
  })

  it('updates an existing server', () => {
    useMCPStore.getState().addServer({
      name: 'my-server',
      type: 'stdio',
      command: 'node',
      args: ['old.mjs'],
    })

    useMCPStore.getState().updateServer('my-server', { args: ['new.mjs'] })

    const servers = useMCPStore.getState().servers
    expect(servers[0].args).toEqual(['new.mjs'])
  })

  it('removes a server and disconnects via Tauri', () => {
    useMCPStore.getState().addServer({
      name: 'my-server',
      type: 'stdio',
      command: 'node',
      args: ['server.mjs'],
    })
    useMCPStore.getState().setServerStatus('my-server', {
      status: 'connected',
      tools: [],
      resources: [],
    })

    useMCPStore.getState().removeServer('my-server')

    const state = useMCPStore.getState()
    expect(state.servers).toHaveLength(0)
    // Status should have been cleaned up
    expect(state.serverStatuses['my-server']).toBeUndefined()
    // Should have called invoke('mcp_disconnect', ...)
    expect(invoke).toHaveBeenCalledWith('mcp_disconnect', { name: 'my-server' })
  })

  it('connects a server via Tauri and updates status', async () => {
    invoke.mockResolvedValueOnce({
      name: 'my-server',
      status: 'connected',
      error: null,
      tools: [],
    })

    useMCPStore.getState().addServer({
      name: 'my-server',
      type: 'stdio',
      command: 'node',
      args: ['server.mjs'],
    })

    await useMCPStore.getState().connectServer('my-server')

    expect(invoke).toHaveBeenCalledWith('mcp_connect', {
      name: 'my-server',
      command: 'node',
      args: ['server.mjs'],
    })

    const status = useMCPStore.getState().serverStatuses['my-server']
    expect(status?.status).toBe('connected')
  })

  it('tracks status changes when connecting fails', async () => {
    invoke.mockRejectedValueOnce(new Error('Connection refused'))

    useMCPStore.getState().addServer({
      name: 'faulty',
      type: 'stdio',
      command: 'bad-command',
      args: [],
    })

    await useMCPStore.getState().connectServer('faulty')

    const status = useMCPStore.getState().serverStatuses['faulty']
    expect(status?.status).toBe('error')
    expect(status?.error).toBe('Connection refused')
  })

  it('toggles a server from disabled to enabled without spawning a process', async () => {
    useMCPStore.getState().addServer({
      name: 'my-server',
      type: 'stdio',
      command: 'node',
      args: [],
      disabled: true,
    })

    // Toggle to enable — should call connectServer internally (which calls invoke)
    await useMCPStore.getState().toggleServer('my-server')

    const server = useMCPStore.getState().servers[0]
    expect(server.disabled).toBeFalsy()
    expect(invoke).not.toHaveBeenCalledWith('mcp_connect', expect.anything())
  })

  it('persists native toggles without deleting secrets or starting a server', async () => {
    invoke.mockResolvedValue(undefined)
    useMCPStore.getState().addServer({name:'google', type:'stdio', command:'node', nativeConfigured:true})
    await useMCPStore.getState().toggleServer('google')
    expect(invoke).toHaveBeenCalledWith('jcode_set_mcp_disabled', {name:'google', disabled:true})
    expect(useMCPStore.getState().servers[0].disabled).toBe(true)
    expect(invoke).not.toHaveBeenCalledWith('mcp_secret_delete', expect.anything())
    expect(invoke).not.toHaveBeenCalledWith('mcp_connect', expect.anything())
    invoke.mockRejectedValueOnce(new Error('write failed'))
    await expect(useMCPStore.getState().toggleServer('google')).rejects.toThrow('write failed')
    expect(useMCPStore.getState().servers[0].disabled).toBe(true)
  })

  it('leaves enabled stdio servers dormant when no live process exists', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_mcp_config') return { mcpServers: {} }
      if (command === 'mcp_list_servers') return []
      if (command === 'mcp_secret_get') return {}
      return undefined
    })

    useMCPStore.getState().addServer({
      name: 's1', type: 'stdio', command: 'node', args: [],
    })
    useMCPStore.getState().addServer({
      name: 's2', type: 'stdio', command: 'node', args: [],
    })

    await useMCPStore.getState().refreshAllServers(true)

    expect(invoke).toHaveBeenCalledWith('mcp_list_servers')
    expect(invoke).not.toHaveBeenCalledWith('mcp_connect', expect.anything())
    expect(useMCPStore.getState().serverStatuses.s1?.status).toBe('configured')
    expect(useMCPStore.getState().serverStatuses.s2?.status).toBe('configured')
  })

  it('refreshes a single enabled server', async () => {
    invoke.mockResolvedValueOnce({
      name: 'my-server',
      status: 'connected',
      error: null,
      tools: [{ name: 'read', description: 'Read file', input_schema: {} }],
    })
    // Second call is mcp_refresh_tools
    invoke.mockResolvedValueOnce([{ name: 'read', description: 'Read file', input_schema: {} }])

    useMCPStore.getState().addServer({
      name: 'my-server', type: 'stdio', command: 'node', args: [],
    })

    await useMCPStore.getState().refreshServer('my-server')

    const status = useMCPStore.getState().serverStatuses['my-server']
    expect(status?.status).toBe('connected')
    expect(status?.tools).toHaveLength(1)
    expect(status?.tools[0].name).toBe('read')
  })

  it('updates existing server instead of duplicating when addServer receives the same name', () => {
    useMCPStore.getState().addServer({ name: 'dup', type: 'stdio', command: 'node', args: ['a.mjs'] })
    useMCPStore.getState().addServer({ name: 'dup', type: 'stdio', command: 'node', args: ['b.mjs'] })

    const servers = useMCPStore.getState().servers
    expect(servers).toHaveLength(1)
    expect(servers[0].args).toEqual(['b.mjs'])
  })

  it('does not spawn a duplicate Rust stdio process for nativeConfigured servers', async () => {
    useMCPStore.getState().addServer({
      name: 'native', type: 'stdio', command: 'node', args: ['srv.mjs'], nativeConfigured: true,
    })

    await useMCPStore.getState().connectServer('native')

    expect(invoke).not.toHaveBeenCalledWith('mcp_connect', expect.anything())
    expect(useMCPStore.getState().serverStatuses.native?.status).toBe('configured')
  })
})

describe('native MCP registration', () => {
  it('registers the exact launch config before discovering the native disk state', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'jcode_read_mcp_config') return { mcpServers: { sellbird: {command:'python', cwd:'E:\\sellbird'} } }
      if (command === 'mcp_list_servers') return []
      return undefined
    })
    await useMCPStore.getState().registerNativeServers([{ name: 'sellbird', type:'stdio', command:'python', args:['-P','-m','sellbird','mcp'], cwd:'E:\\sellbird', env:{KEY:'fixture'} }])
    expect(invoke).toHaveBeenCalledWith('jcode_register_mcp_servers', { servers: { sellbird: { type:'stdio', command:'python', args:['-P','-m','sellbird','mcp'], cwd:'E:\\sellbird', env:{KEY:'fixture'} } } })
    expect(useMCPStore.getState().servers[0]).toMatchObject({ name:'sellbird', nativeConfigured:true, cwd:'E:\\sellbird' })
    expect(useMCPStore.getState().servers[0].env).toBeUndefined()
  })
  it('does not publish a server if native registration fails', async () => {
    invoke.mockRejectedValueOnce(new Error('name conflict'))
    await expect(useMCPStore.getState().registerNativeServers([{name:'existing',type:'stdio',command:'python'}])).rejects.toThrow('name conflict')
    expect(useMCPStore.getState().servers).toEqual([])
  })
  it('uses native CLI test and discovers reported tool names without a second runtime', async () => {
    useMCPStore.getState().addServer({name:'sellbird',type:'stdio',command:'python',nativeConfigured:true})
    invoke.mockResolvedValueOnce({success:true,output:"Connected and disconnected cleanly.\nTools: 2\n  status\n  list_products"})
    await useMCPStore.getState().refreshServer('sellbird')
    expect(invoke).toHaveBeenCalledWith('jcode_test_mcp_server',{name:'sellbird'})
    expect(useMCPStore.getState().serverStatuses.sellbird).toMatchObject({status:'tested',tools:[{name:'status'},{name:'list_products'}]})
    expect(invoke).not.toHaveBeenCalledWith('mcp_connect', expect.anything())
  })
})
