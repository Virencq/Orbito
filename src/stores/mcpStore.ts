import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { invoke } from '@tauri-apps/api/core';
import type { MCPServerConfig, MCPServerStatus, MCPTool, MCPResource } from '../types/mcp';
import { markMcpConfigChanged } from '../utils/jcodeClient';
import {
  redactMCPServersForPersistence,
  splitMCPServerSecrets,
  type MCPSecretBundle,
} from '../utils/mcpConfigSecurity';

// ---- Tauri command response types (matches Rust mcp_manager.rs) ----

interface RustMCPTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

interface RustMCPServerStatus {
  name: string;
  status: string;
  error: string | null;
  tools: RustMCPTool[];
}

interface RemoteMCPTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface RemoteMCPResource {
  name: string;
  uri: string;
  description?: string;
  mimeType?: string;
}

async function loadServerSecrets(name: string): Promise<MCPSecretBundle> {
  try {
    return await invoke<MCPSecretBundle>('mcp_secret_get', { name });
  } catch (error) {
    console.warn(`[mcp] Unable to load protected credentials for "${name}":`, error);
    return {};
  }
}

async function saveServerSecrets(config: MCPServerConfig): Promise<MCPServerConfig> {
  const split = splitMCPServerSecrets(config);
  if (Object.keys(split.secrets).length > 0) {
    await invoke('mcp_secret_merge', { name: config.name, values: split.secrets });
  }
  return split.config;
}

// Share startup discovery across app remounts; explicit user refreshes bypass this cache.
let mcpStartupDiscovery: Promise<void> | null = null;

interface MCPState {
  servers: MCPServerConfig[];
  serverStatuses: Record<string, MCPServerStatus>;

  // Actions
  addServer: (config: MCPServerConfig) => void;
  registerNativeServers: (configs: MCPServerConfig[]) => Promise<void>;
  importClaudeServer: (name: string, cwd?: string) => Promise<void>;
  registerSavedServer: (name: string) => Promise<void>;
  updateServer: (name: string, config: Partial<MCPServerConfig>) => void;
  removeServer: (name: string) => void;
  toggleServer: (name: string) => Promise<void>;

  // Status
  setServerStatus: (name: string, status: Partial<MCPServerStatus>) => void;
  refreshServer: (name: string) => Promise<void>;
  refreshAllServers: (force?: boolean) => Promise<void>;

  // Direct MCP operations (via Tauri)
  connectServer: (name: string) => Promise<void>;
  disconnectServer: (name: string) => Promise<void>;
  installRemoteServer: (config: MCPServerConfig, autoConnect?: boolean) => Promise<void>;
}

// Helper to map Rust type to local type
function mapRustTools(tools: RustMCPTool[]): MCPTool[] {
  return tools.map(t => ({
    name: t.name,
    description: t.description || '',
    inputSchema: t.input_schema || {},
  }));
}

function mapRustStatus(rs: RustMCPServerStatus): MCPServerStatus {
  return {
    name: rs.name,
    status: (rs.status as MCPServerStatus['status']) || 'error',
    error: rs.error || undefined,
    tools: mapRustTools(rs.tools || []),
    resources: [],
  };
}

const DEFAULT_SERVERS: MCPServerConfig[] = [];

export const useMCPStore = create<MCPState>()(
  persist(
    (set, get) => ({
      servers: DEFAULT_SERVERS,
      serverStatuses: {},

      registerNativeServers: async (configs) => {
        const entries: Record<string, unknown> = Object.create(null);
        for (const cfg of configs) {
          if (!cfg.name.trim() || Object.prototype.hasOwnProperty.call(entries, cfg.name)) throw new Error('Each MCP server needs a unique name.');
          if (cfg.toolFilter || cfg.auth?.type === 'oauth' && (cfg.auth.clientId || cfg.auth.scopes?.length)) {
            throw new Error('Native JCode does not support these custom tool filters or OAuth client overrides.');
          }
          const { name, nativeConfigured: _native, hasStoredSecrets: _secrets, auth: _auth, toolFilter: _filter, ...entry } = cfg;
          entries[name] = entry;
        }
        await invoke('jcode_register_mcp_servers', { servers: entries });
        markMcpConfigChanged();
        await get().refreshAllServers(true);
      },

      importClaudeServer: async (name, cwd) => {
        await invoke('jcode_import_claude_mcp', { name, cwd: cwd || null, enable: true });
        markMcpConfigChanged();
        await get().refreshAllServers(true);
      },

      registerSavedServer: async (name) => {
        const cfg = get().servers.find(s => s.name === name);
        if (!cfg || cfg.nativeConfigured) return;
        const secrets = cfg.hasStoredSecrets ? await invoke<MCPSecretBundle>('mcp_secret_get', { name }) : {};
        await get().registerNativeServers([{ ...cfg, env: secrets.env ?? cfg.env, headers: secrets.headers ?? cfg.headers }]);
      },

      addServer: (config) => {
        const split = splitMCPServerSecrets(config);
        set((state) => {
          const exists = state.servers.some((server) => server.name === split.config.name);
          return {
            servers: exists
              ? state.servers.map((server) =>
                  server.name === split.config.name ? { ...server, ...split.config } : server
                )
              : [...state.servers, split.config],
          };
        });
        if (Object.keys(split.secrets).length > 0) {
          invoke('mcp_secret_merge', { name: config.name, values: split.secrets }).catch((error) => {
            console.warn(`[mcp] Unable to protect credentials for "${config.name}":`, error);
          });
        }
      },

      updateServer: (name, updates) => {
        const existing = get().servers.find((server) => server.name === name);
        if (!existing) return;
        const split = splitMCPServerSecrets({ ...existing, ...updates, name });
        set((state) => ({
          servers: state.servers.map((server) =>
            server.name === name ? split.config : server
          ),
        }));
        if (Object.keys(split.secrets).length > 0) {
          invoke('mcp_secret_merge', { name, values: split.secrets }).catch((error) => {
            console.warn(`[mcp] Unable to protect credentials for "${name}":`, error);
          });
        }
      },

      removeServer: (name) => {
        // Disconnect from the correct backend without re-adding a status entry
        // after the config has been removed.
        const server = get().servers.find((item) => item.name === name);
        if (server?.nativeConfigured) return; // Disable native entries without deleting credentials.
        if (server?.type === 'stdio' && !server.nativeConfigured) {
          invoke('mcp_disconnect', { name }).catch(() => {});
        }
        invoke('mcp_secret_delete', { name }).catch(() => {});

        set((state) => {
          const newStatuses = { ...state.serverStatuses };
          delete newStatuses[name];
          return {
            servers: state.servers.filter((s) => s.name !== name),
            serverStatuses: newStatuses,
          };
        });
      },

      toggleServer: async (name) => {
        const server = get().servers.find((s) => s.name === name);
        if (!server) return;
        const disabled = !server.disabled;
        if (server.nativeConfigured) {
          await invoke('jcode_set_mcp_disabled', { name, disabled });
          markMcpConfigChanged();
        }
        set((state) => ({
          servers: state.servers.map((s) => s.name === name ? { ...s, disabled } : s),
        }));
        get().setServerStatus(name, { status: disabled ? 'disabled' : 'configured', error: undefined, tools: [], resources: [] });
        if (disabled && !server.nativeConfigured) await get().disconnectServer(name);
      },

      setServerStatus: (name, status) => {
        set((state) => ({
          serverStatuses: {
            ...state.serverStatuses,
            [name]: { ...state.serverStatuses[name], ...status } as MCPServerStatus,
          },
        }));
      },

      connectServer: async (name) => {
        const { servers } = get();
        const server = servers.find((s) => s.name === name);
        if (!server || server.disabled) return;

        // Native JCode MCP servers are launched directly by JCode from ~/.jcode/mcp.json.
        // Do not spawn a second stdio copy inside Orbito's Rust MCPManager.
        if (server.nativeConfigured) {
          get().setServerStatus(name, { status: 'configured', error: undefined, tools: [], resources: [] });
          return;
        }

        get().setServerStatus(name, { status: 'connecting', tools: [], resources: [] });

        // JCode ACP currently consumes MCP from on-disk stdio configuration.
        // Do not pretend HTTP/SSE servers are connected through the removed
        // S-Loop sidecar; surface the capability boundary explicitly.
        if (server.type === 'sse' || server.type === 'http') {
          get().setServerStatus(name, {
            status: 'error',
            error: 'HTTP/SSE MCP is not supported by the JCode ACP runtime. Use a stdio MCP server.',
            tools: [],
            resources: [],
          });
          return;
        }

        // stdio type: connect via Rust backend
        try {
          const command = server.type === 'stdio' ? (server.command || '') : '';
          const args = server.type === 'stdio' ? (server.args || []) : [];
          const secrets = server.hasStoredSecrets
            ? await loadServerSecrets(name)
            : {};
          const resolvedEnv = { ...(secrets.env || {}), ...(server.env || {}) };

          const result = await invoke<RustMCPServerStatus>('mcp_connect', {
            name,
            command,
            args,
            ...(Object.keys(resolvedEnv).length > 0 ? { env: resolvedEnv } : {}),
          });

          get().setServerStatus(name, mapRustStatus(result));

          // If connected successfully, refresh tools in the background
          if (result.status === 'connected') {
            invoke<RustMCPTool[]>('mcp_refresh_tools', { name })
              .then((tools) => {
                get().setServerStatus(name, {
                  tools: mapRustTools(tools || []),
                });
              })
              .catch((err) => {
                console.warn(`[mcp] Failed to refresh tools for '${name}':`, err);
              });
          }
        } catch (error) {
          get().setServerStatus(name, {
            status: 'error',
            error: error instanceof Error ? error.message : String(error),
            tools: [],
            resources: [],
          });
        }
      },

      disconnectServer: async (name) => {
        const { servers } = get();
        const server = servers.find((s) => s.name === name);

        if (server?.type === 'stdio' && !server.nativeConfigured) {
          try {
            await invoke('mcp_disconnect', { name });
          } catch {
            // Ignore disconnect errors
          }
        }
        get().setServerStatus(name, { status: 'disabled', tools: [], resources: [] });
      },

      installRemoteServer: async (config, autoConnect = true) => {
        const publicConfig = await saveServerSecrets(config);
        const existing = get().servers.find((server) => server.name === config.name);
        if (existing) {
          get().updateServer(config.name, publicConfig);
        } else {
          get().addServer(publicConfig);
        }

        if (autoConnect && !publicConfig.disabled) {
          await get().connectServer(config.name);
        }
      },

      refreshServer: async (name) => {
        const { servers } = get();
        const server = servers.find((s) => s.name === name);
        if (!server || server.disabled) {
          get().setServerStatus(name, { status: 'disabled', tools: [], resources: [] });
          return;
        }

        if (server.nativeConfigured) {
          get().setServerStatus(name, { status: 'connecting', error: undefined, testOutput: undefined, tools: [], resources: [] });
          try {
            const result = await invoke<{ success: boolean; output: string; tools?: string[] }>('jcode_test_mcp_server', { name });
            const lines = result.output.split(/\r?\n/);
            const toolHeader = lines.findIndex(line => /^Tools: \d+$/.test(line.trim()));
            const count = toolHeader >= 0 ? Number(lines[toolHeader].trim().split(' ')[1]) : 0;
            const names = result.tools ?? (toolHeader < 0 ? [] : lines.slice(toolHeader + 1, toolHeader + 1 + count)
              .filter(line => /^\s{2}\S/.test(line)).map(line => line.trim()));
            const tools = names.map(name => ({ name, description: '', inputSchema: {} }));
            get().setServerStatus(name, { status: result.success ? 'tested' : 'error', testOutput: result.output,
              error: result.success ? undefined : 'Native JCode MCP connection test failed.', tools, resources: [] });
          } catch (error) {
            get().setServerStatus(name, { status: 'error', error: String(error), tools: [], resources: [] });
          }
          return;
        }

        if (server.type !== 'stdio') {
          get().setServerStatus(name, { status: 'error', error: 'Register this server in JCode before testing.', tools: [], resources: [] });
          return;
        }

        // stdio: refresh via Rust backend
        try {
          const status = await invoke<RustMCPServerStatus>('mcp_get_status', { name });
          get().setServerStatus(name, mapRustStatus(status));

          // Refresh tools in background
          if (status.status === 'connected') {
            const tools = await invoke<RustMCPTool[]>('mcp_refresh_tools', { name });
            get().setServerStatus(name, { tools: mapRustTools(tools || []) });
          }
        } catch {
          get().setServerStatus(name, { status: 'configured', tools: [], resources: [] });
        }
      },

      refreshAllServers: async (force = false) => {
        if (!force && mcpStartupDiscovery) return mcpStartupDiscovery;
        const discovery = (async () => {
        // Import servers configured directly in JCode's ~/.jcode/mcp.json first.
        // Merge by name so existing Cowork entries and secrets are not overwritten.
        try {
          const diskConfig = await invoke<unknown>('jcode_read_mcp_config');
          if (diskConfig && typeof diskConfig === 'object') {
            const rawServers = (diskConfig as Record<string, unknown>).mcpServers;
            if (rawServers && typeof rawServers === 'object' && !Array.isArray(rawServers)) {
              const currentNames = new Set(Object.keys(rawServers));
              set(state => ({ servers: state.servers.filter(s => !s.nativeConfigured || currentNames.has(s.name)) }));
              for (const [name, raw] of Object.entries(rawServers as Record<string, unknown>)) {
                if (!raw || typeof raw !== 'object') continue;
                const item = raw as Record<string, unknown>;
                const disabled = item.disabled === true || item.enabled === false;
                const type = item.type === 'sse' ? 'sse' : item.type === 'http' || item.type === 'streamable-http' || typeof item.url === 'string' ? 'http' : 'stdio';
                const command = typeof item.orbitoCommand === 'string' ? item.orbitoCommand : typeof item.command === 'string' ? item.command : undefined;
                if (type === 'stdio' && !command) continue;
                const config: MCPServerConfig = {
                  name, type, command, disabled, nativeConfigured: true,
                  ...(typeof item.cwd === 'string' ? { cwd: item.cwd } : {}),
                  ...(typeof item.url === 'string' ? { url: item.url } : {}),
                };
                set(state => ({ servers: [...state.servers.filter(s => s.name !== name), config] }));
              }
            }
          }
        } catch (error) {
          console.warn('[mcp] Could not import JCode MCP config:', error);
          if (force) throw error;
        }

        const { servers } = get();
        const enabledServers = servers.filter((s) => !s.disabled);
        const statusMap: Record<string, MCPServerStatus> = {};

        // Fetch stdio MCP status from Rust backend
        try {
          const statuses = await invoke<RustMCPServerStatus[]>('mcp_list_servers');
          for (const s of statuses) {
            statusMap[s.name] = mapRustStatus(s);
          }
        } catch {
          // A status refresh must never start every configured server.
          // Leave enabled stdio servers dormant until the runtime requests one.
        }

        // JCode currently supports stdio MCP servers only. Mark configured
        // remote entries explicitly instead of probing a removed sidecar.
        for (const server of enabledServers) {
          if (server.nativeConfigured) {
            statusMap[server.name] = { name: server.name, status: 'configured', tools: [], resources: [] };
          } else if (server.type === 'sse' || server.type === 'http') {
            statusMap[server.name] = {
              name: server.name,
              status: 'error',
              error: 'HTTP/SSE MCP is not supported by the JCode ACP runtime. Use a stdio MCP server.',
              tools: [],
              resources: [],
            };
          }
        }

        // Publish the live snapshot without auto-starting configured stdio
        // servers. They remain dormant until a request explicitly needs them.
        // JCode ACP owns its configured MCP runtime; this store must not spawn
        // a second process for every enabled server during application startup.
        set({ serverStatuses: statusMap });

        for (const server of enabledServers) {
          if (server.type === 'stdio' && !statusMap[server.name]) {
            statusMap[server.name] = {
              name: server.name,
              status: 'configured',
              error: undefined,
              tools: [],
              resources: [],
            };
          }
        }
        set({ serverStatuses: statusMap });

        // Mark disabled servers
        for (const server of servers) {
          if (server.disabled) {
            get().setServerStatus(server.name, { status: 'disabled', tools: [], resources: [] });
          }
        }
        })();
        mcpStartupDiscovery = discovery;
        await discovery;
      },
    }),
    {
      name: 'snotra-mcp-storage',
      partialize: (state) => ({
        servers: redactMCPServersForPersistence(state.servers),
      }),
      merge: (persisted, current) => {
        const stored = (persisted as Partial<MCPState>)?.servers || [];
        const servers = stored.map((server) => {
          const split = splitMCPServerSecrets(server);
          if (Object.keys(split.secrets).length > 0) {
            invoke('mcp_secret_merge', {
              name: server.name,
              values: split.secrets,
            }).catch((error) => {
              console.warn(`[Orbito] Could not migrate MCP secrets for ${server.name}:`, error)
            });
          }
          return split.config;
        });
        return { ...current, servers };
      },
    }
  )
);
