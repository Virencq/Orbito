import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { confirm } from '@tauri-apps/plugin-dialog';
import { useTranslation } from 'react-i18next';
import {
  Server,
  Plus,
  Trash2,
  RefreshCw,
  Power,
  PowerOff,
  ChevronDown,
  Wrench,
  FileText,
  Code,
  FileCode,
} from 'lucide-react';
import { useMCPStore } from '../../stores';
import type { MCPServerConfig, MCPTransportType, MCPTool, MCPResource } from '../../types/mcp';

export function MCPSettings() {
  const { t } = useTranslation();
  const { servers, serverStatuses, removeServer, toggleServer, refreshServer, refreshAllServers, importClaudeServer, registerSavedServer } =
    useMCPStore();
  const [showAddModal, setShowAddModal] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const changeAvailability = async (name: string) => {
    setPending(name); setError(null); setSaved(false);
    try { await toggleServer(name); setSaved(true); }
    catch (e) { setError(String(e)); }
    finally { setPending(null); }
  };
  const [expandedServer, setExpandedServer] = useState<string | null>(null);

  const [claudeNames, setClaudeNames] = useState<string[] | null>(null);
  const [claudeName, setClaudeName] = useState('');
  const [claudeCwd, setClaudeCwd] = useState('');
  const handleRefreshAll = async () => {
    setError(null);
    try { await refreshAllServers(true); } catch (e) { setError(String(e)); }
  };
  const scanClaude = async () => {
    setError(null);
    try {
      const names = await invoke<string[]>('list_claude_mcp_servers');
      setClaudeNames(names); setClaudeName(names[0] || ''); setClaudeCwd('');
    } catch (e) { setError(String(e)); }
  };
  const importSelected = async () => {
    if (!claudeName || !await confirm(`Register and enable "${claudeName}" from your local Claude Desktop configuration? JCode may launch this trusted server in future sessions.`, { title: 'Approve MCP registration' })) return;
    setPending(claudeName); setError(null);
    try { await importClaudeServer(claudeName, claudeCwd.trim() || undefined); setSaved(true); setClaudeNames(null); }
    catch (e) { setError(String(e)); }
    finally { setPending(null); }
  };

  return (
    <div className="space-y-8 animate-slide-up">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-2xl font-bold tracking-tight text-[var(--color-text)]">{t('mcp.title')}</h3>
          <p className="text-sm text-[var(--color-text-secondary)] mt-1">
            {t('mcp.description')}
          </p>
        </div>
        <div className="flex gap-3">
          <button
            onClick={handleRefreshAll}
            className="btn-secondary flex items-center gap-2 text-sm"
          >
            <RefreshCw className="w-4 h-4" />
            {t('mcp.syncAll')}
          </button>
          <button className="btn-secondary text-sm" onClick={() => void scanClaude()}>Import Claude Desktop</button>
          <button
            onClick={() => setShowAddModal(true)}
            className="btn-primary flex items-center gap-2 text-sm"
          >
            <Plus className="w-4 h-4" />
            {t('mcp.addServer')}
          </button>
        </div>
      </div>

      {claudeNames && <div className="space-y-3 rounded-lg border border-border p-4">
        <p className="text-sm">Select a trusted server to import directly into JCode. Credentials stay local.</p>
        {claudeNames.length ? <>
          <select className="w-full rounded border border-border p-2 bg-surface" value={claudeName} onChange={e => setClaudeName(e.target.value)}>
            {claudeNames.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          <input className="w-full rounded border border-border p-2 bg-surface" value={claudeCwd} onChange={e => setClaudeCwd(e.target.value)} placeholder="Optional absolute working directory" />
          <button className="btn-primary" disabled={!!pending} onClick={() => void importSelected()}>Import and enable</button>
        </> : <p>No Claude Desktop MCP servers found.</p>}
        <button className="btn-secondary ml-2" onClick={() => setClaudeNames(null)}>Cancel</button>
      </div>}
      {error && <p role="alert" className="text-sm text-[var(--color-error)]">{error}</p>}
      {saved && <p role="status" className="text-sm text-[var(--color-text-secondary)]">Availability saved. Existing JCode sessions may retain their connections. Finish active work and restart the JCode daemon if needed; OAuth credentials are unchanged.</p>}
      {servers.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 px-4 border-2 border-dashed border-[var(--color-border)] rounded-[var(--radius-lg)] bg-[var(--color-surface-secondary)]/50">
          <div className="w-16 h-16 bg-[var(--color-accent-muted)] rounded-full flex items-center justify-center mb-4">
            <Server className="w-8 h-8 text-[var(--color-accent)] opacity-80" />
          </div>
          <h4 className="text-lg font-semibold text-[var(--color-text)]">{t('mcp.emptyTitle')}</h4>
          <p className="text-sm text-[var(--color-text-secondary)] text-center max-w-xs mt-2">
            {t('mcp.emptyDesc')}
          </p>
        </div>
      ) : (
        <div className="grid gap-4">
          {servers.map((server) => (
            <MCPServerCard
              key={server.name}
              server={server}
              status={serverStatuses[server.name]}
              expanded={expandedServer === server.name}
              onToggleExpand={() =>
                setExpandedServer(expandedServer === server.name ? null : server.name)
              }
              busy={pending !== null}
              onToggle={() => void changeAvailability(server.name)}
              onRemove={() => { if (window.confirm(`Remove ${server.name} from Orbito? Disable it instead to keep configuration.`)) removeServer(server.name) }}
              onRefresh={() => void (async () => {
                setPending(server.name); setError(null);
                try {
                  if (!server.nativeConfigured) {
                    if (!await confirm(`Register "${server.name}" in JCode? This may allow JCode to launch the server.`)) return;
                    await registerSavedServer(server.name);
                  }
                  await refreshServer(server.name);
                } catch (e) { setError(String(e)); }
                finally { setPending(null); }
              })()}
            />
          ))}
        </div>
      )}

      {showAddModal && <AddMCPServerModal onClose={() => setShowAddModal(false)} />}
    </div>
  );
}

interface MCPServerCardProps {
  server: MCPServerConfig;
  status?: { status: string; error?: string; testOutput?: string; tools: MCPTool[]; resources: MCPResource[] };
  expanded: boolean;
  busy: boolean;
  onToggleExpand: () => void;
  onToggle: () => void;
  onRemove: () => void;
  onRefresh: () => void;
}

function MCPServerCard({
  server,
  status,
  expanded,
  busy,
  onToggleExpand,
  onToggle,
  onRemove,
  onRefresh,
}: MCPServerCardProps) {
  const { t } = useTranslation();
  const statusColors: Record<string, string> = {
    connected: 'bg-[var(--color-success)]',
    connecting: 'bg-yellow-500 animate-pulse',
    'auth-required': 'bg-orange-500 animate-pulse',
    error: 'bg-[var(--color-error)]',
    disabled: 'bg-[var(--color-text-tertiary)]',
    configured: 'bg-[var(--color-text-secondary)]',
    tested: 'bg-[var(--color-success)]',
  };

  const currentStatus = server.disabled ? 'disabled' : !server.nativeConfigured && status?.status === 'disabled' ? 'configured' : status?.status || 'configured';

  return (
    <div className={`group transition-all duration-300 border ${
      expanded 
        ? 'border-[var(--color-accent)] shadow-md' 
        : 'border-[var(--color-border)] hover:border-[var(--color-accent-light)]'
    } rounded-[var(--radius-md)] overflow-hidden bg-[var(--color-surface)]`}>
      <div
        className={`flex items-center justify-between p-4 cursor-pointer transition-colors ${
          expanded ? 'bg-[var(--color-accent-muted)]' : 'hover:bg-[var(--color-surface-secondary)]'
        }`}
        onClick={onToggleExpand}
      >
        <div className="flex items-center gap-4 min-w-0">
          <div className={`p-2.5 rounded-xl transition-colors ${
            currentStatus === 'connected' ? 'bg-[var(--color-accent)] text-white' : 'bg-[var(--color-surface-secondary)] text-[var(--color-text-tertiary)]'
          }`}>
            <Server className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-bold text-[var(--color-text)] truncate">{server.name}</span>
              <div className={`w-2 h-2 rounded-full ${statusColors[currentStatus]}`} />
            </div>
            <p className="text-xs text-[var(--color-text-secondary)] truncate mt-0.5 uppercase tracking-wider font-bold opacity-60">
              {server.type} · {currentStatus === "configured" ? (server.nativeConfigured ? "Configured · JCode managed" : "Not registered in JCode") : currentStatus === "tested" ? "Test passed · disconnected" : currentStatus}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button
            role="switch"
            aria-checked={!server.disabled}
            aria-label={`${server.disabled ? "Enable" : "Disable"} ${server.name}`}
            title={server.disabled ? "Enable server" : "Disable server (keep configuration)"}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-bold transition-all ${
              !server.disabled 
                ? 'bg-[var(--color-success)]/10 text-[var(--color-success)] hover:bg-[var(--color-success)]/20' 
                : 'bg-[var(--color-surface-secondary)] text-[var(--color-text-tertiary)] hover:bg-[var(--color-surface-tertiary)]'
            }`}
          >
            {!server.disabled ? (
              <><Power className="w-3.5 h-3.5" /> Enabled</>
            ) : (
              <><PowerOff className="w-3.5 h-3.5" /> Disabled</>
            )}
          </button>

          <div className="w-[1px] h-6 bg-[var(--color-border)] mx-1" />

          <button
            onClick={(e) => {
              e.stopPropagation();
              onRefresh();
            }}
            className="p-2 text-[var(--color-text-tertiary)] hover:text-[var(--color-accent)] hover:bg-[var(--color-accent-muted)] rounded-lg transition-all"
            disabled={busy || (!!server.disabled && !!server.nativeConfigured)}
            title={server.nativeConfigured ? "Test native JCode connection and discover tools" : "Register this saved server in JCode"}
          >
            <RefreshCw className="w-4 h-4" />
          </button>
          
          <button
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            className="p-2 text-[var(--color-text-tertiary)] hover:text-[var(--color-error)] hover:bg-[var(--color-error-bg)] rounded-lg transition-all"
            disabled={server.nativeConfigured}
            title={server.nativeConfigured ? "Disable native servers rather than deleting their configuration" : t('mcp.remove')}
          >
            <Trash2 className="w-4 h-4" />
          </button>
          
          <div className={`transition-transform duration-300 ${expanded ? 'rotate-180' : ''}`}>
            <ChevronDown className="w-4 h-4 text-[var(--color-text-tertiary)]" />
          </div>
        </div>
      </div>

      {expanded && (
        <div className="p-6 border-t border-[var(--color-border)] bg-[var(--color-surface)] animate-slide-up space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div className="space-y-4">
              <div>
                <label className="text-[10px] font-bold uppercase tracking-widest text-[var(--color-text-tertiary)] mb-1.5 block">
                  {t('mcp.configuration')}
                </label>
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-mono text-[var(--color-text-secondary)] bg-[var(--color-surface-secondary)] p-3 rounded-xl border border-[var(--color-border)]">
                    <span className="text-[var(--color-accent)] opacity-50 font-bold">{t('mcp.type')}</span>
                    {server.type}
                  </div>
                  {server.type === 'stdio' ? (
                    <div className="flex flex-col gap-1 p-3 bg-[var(--color-surface-secondary)] rounded-xl border border-[var(--color-border)]">
                       <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--color-text-tertiary)] opacity-50">{t('mcp.command')}</span>
                       <code className="text-xs font-mono text-[var(--color-text)] break-all">
                        {server.command} {server.args?.join(' ')}
                        {server.cwd && <span className="block">Working directory: {server.cwd}</span>}
                       </code>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1 p-3 bg-[var(--color-surface-secondary)] rounded-xl border border-[var(--color-border)]">
                       <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--color-text-tertiary)] opacity-50">{t('mcp.url')}</span>
                       <code className="text-xs font-mono text-[var(--color-text)] break-all">{server.url}</code>
                    </div>
                  )}
                </div>
              </div>

              {status?.testOutput && <pre className="text-xs whitespace-pre-wrap break-all max-h-48 overflow-auto">{status.testOutput}</pre>}
              {status?.error && (
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-widest text-[var(--color-error)] mb-1.5 block">
                    {t('mcp.connectionError')}
                  </label>
                  <div className="text-xs font-mono p-3 bg-[var(--color-error-bg)] border border-[var(--color-error)]/20 text-[var(--color-error)] rounded-xl">
                    {status.error}
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-4">
              {status?.tools && status.tools.length > 0 && (
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-widest text-[var(--color-text-tertiary)] mb-2 block">
                    {t('mcp.availableTools', { count: status.tools.length })}
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {status.tools.map((tool, i) => (
                      <span
                        key={i}
                        className="flex items-center gap-1.5 text-[11px] px-3 py-1.5 bg-[var(--color-surface-secondary)] text-[var(--color-text)] border border-[var(--color-border)] rounded-lg font-bold shadow-sm"
                      >
                        <Wrench size={10} className="text-[var(--color-accent)]" />
                        {tool.name}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {status?.resources && status.resources.length > 0 && (
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-widest text-[var(--color-text-tertiary)] mb-2 block">
                    {t('mcp.resources', { count: status.resources.length })}
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {status.resources.map((resource, i) => (
                      <span
                        key={i}
                        className="flex items-center gap-1.5 text-[11px] px-3 py-1.5 bg-[var(--color-surface-secondary)] text-[var(--color-text)] border border-[var(--color-border)] rounded-lg font-bold shadow-sm"
                      >
                        <FileText size={10} className="text-[var(--color-success)]" />
                        {resource.name}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Auto-detect MCP transport type. URL-based configs use modern Streamable HTTP
// first; the backend transparently falls back to legacy SSE when necessary.
function inferType(server: Record<string, unknown>): MCPTransportType {
  const configuredType = server.type || server.transport;
  if (typeof configuredType === 'string' && (configuredType === 'sse' || configuredType === 'http' || configuredType === 'stdio')) {
    return configuredType as MCPTransportType;
  }
  if (server.url && typeof server.url === 'string' && server.url.startsWith('http')) {
    return 'http';
  }
  return 'stdio';
}

function parseJSONConfig(data: unknown): MCPServerConfig[] {
  const results: MCPServerConfig[] = [];

  if (!data || typeof data !== 'object') return results;

  const obj = data as Record<string, unknown>;

  // Format 1: { mcpServers: { name: { type, command, args, ... } } }
  if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
    for (const [name, cfg] of Object.entries(obj.mcpServers)) {
      if (cfg && typeof cfg === 'object') {
        const server = cfg as Record<string, unknown>;
        results.push({
          name,
          type: inferType(server),
          command: server.command as string | undefined,
          cwd: server.cwd as string | undefined,
          args: server.args as string[] | undefined,
          url: server.url as string | undefined,
          headers: server.headers as Record<string, string> | undefined,
          env: server.env as Record<string, string> | undefined,
          auth: server.auth as MCPServerConfig['auth'],
          toolFilter: server.toolFilter as MCPServerConfig['toolFilter'],
          disabled: server.disabled === true || server.enabled === false,
        });
      }
    }
    return results;
  }

  // Format 2: Array of server configs
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && typeof item === 'object') {
        const server = item as Record<string, unknown>;
        results.push({
          name: (server.name as string) || 'unnamed',
          type: inferType(server),
          command: server.command as string | undefined,
          cwd: server.cwd as string | undefined,
          args: server.args as string[] | undefined,
          url: server.url as string | undefined,
          env: server.env as Record<string, string> | undefined,
          headers: server.headers as Record<string, string> | undefined,
          auth: server.auth as MCPServerConfig['auth'],
          toolFilter: server.toolFilter as MCPServerConfig['toolFilter'],
          disabled: server.disabled === true || server.enabled === false,
        });
      }
    }
    return results;
  }

  // Format 3: Single object with name
  if (obj.name) {
    results.push({
      name: obj.name as string,
      type: inferType(obj),
      command: obj.command as string | undefined,
          cwd: obj.cwd as string | undefined,
      args: obj.args as string[] | undefined,
      url: obj.url as string | undefined,
      headers: obj.headers as Record<string, string> | undefined,
      env: obj.env as Record<string, string> | undefined,
      auth: obj.auth as MCPServerConfig['auth'],
      toolFilter: obj.toolFilter as MCPServerConfig['toolFilter'],
      disabled: obj.disabled === true || obj.enabled === false,
    });
  }

  return results;
}

interface AddMCPServerModalProps {
  onClose: () => void;
}

function AddMCPServerModal({ onClose }: AddMCPServerModalProps) {
  const { t } = useTranslation();
  const { registerNativeServers } = useMCPStore();
  const [cwd, setCwd] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [type, setType] = useState<MCPTransportType>('stdio');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [url, setUrl] = useState('');
  const [headers, setHeaders] = useState('');
  const [authType, setAuthType] = useState<'none' | 'bearer' | 'oauth'>('none');
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthScopes, setOauthScopes] = useState('');
  const [toolAllow, setToolAllow] = useState('');
  const [toolDeny, setToolDeny] = useState('');
  const [inputMode, setInputMode] = useState<'form' | 'json'>('form');
  const [jsonText, setJsonText] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setJsonError(null);
    try {
    if (inputMode === 'json') {
      try {
        const parsed = JSON.parse(jsonText);
        const configs = parseJSONConfig(parsed);
        if (configs.length === 0) {
          setJsonError(t('mcp.jsonParseError'));
          return;
        }
        if (!await confirm(`Register ${configs.map(c => c.name).join(', ')} in JCode? Only continue for trusted MCP servers.`)) return;
        await registerNativeServers(configs);
        onClose();
      } catch (err) {
        setJsonError(err instanceof Error ? err.message : t('mcp.invalidJson'));
      }
      return;
    }

    const config: MCPServerConfig = {
      name,
      type,
      ...(type === 'stdio'
        ? { command, cwd: cwd.trim() || undefined, args: args.trim() ? args.split(/\r?\n/).filter(a => a.length > 0) : [] }
        : {
            url,
            ...(headers.trim() ? { headers: parseHeaders(headers) } : {}),
            ...(authType !== 'none'
              ? {
                  auth: {
                    type: authType,
                    ...(authType === 'oauth' && oauthClientId.trim()
                      ? { clientId: oauthClientId.trim() }
                      : {}),
                    ...(authType === 'oauth' && oauthScopes.trim()
                      ? { scopes: oauthScopes.split(/[\s,]+/).filter(Boolean) }
                      : {}),
                  },
                }
              : {}),
            ...((toolAllow.trim() || toolDeny.trim())
              ? {
                  toolFilter: {
                    ...(toolAllow.trim()
                      ? { allow: toolAllow.split(/[\s,]+/).filter(Boolean) }
                      : {}),
                    ...(toolDeny.trim()
                      ? { deny: toolDeny.split(/[\s,]+/).filter(Boolean) }
                      : {}),
                  },
                }
              : {}),
          }),
    };

    if (!await confirm(`Register "${config.name}" in JCode? Only continue for trusted MCP servers.`)) return;
    await registerNativeServers([config]);
    onClose();
    } catch (err) { setJsonError(String(err)); }
    finally { setBusy(false); }
  };

  const parseHeaders = (h: string): Record<string, string> => {
    const result: Record<string, string> = {};
    for (const line of h.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx > 0) {
        const key = trimmed.slice(0, colonIdx).trim();
        const value = trimmed.slice(colonIdx + 1).trim();
        if (key) result[key] = value;
      }
    }
    return result;
  };

  return (
    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-fade-in">
      <div className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-[var(--radius-lg)] shadow-2xl w-full max-w-lg overflow-hidden animate-slide-up">
        <div className="px-8 pt-8 pb-6">
          <h3 className="text-2xl font-bold text-[var(--color-text)]">{t('mcp.newServer')}</h3>
          <p className="text-sm text-[var(--color-text-secondary)] mt-1">{t('mcp.newServerDesc')}</p>
        </div>

        <form onSubmit={handleSubmit} className="px-8 pb-8">
          <div className="flex gap-1 p-1 bg-[var(--color-surface-secondary)] rounded-xl mb-4">
            <button
              type="button"
              onClick={() => setInputMode('form')}
              className={`flex-1 py-2 px-4 text-xs font-bold rounded-lg transition-all ${
                inputMode === 'form'
                  ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-sm'
                  : 'text-[var(--color-text-tertiary)] hover:text-[var(--color-text)]'
              }`}
            >
              <Code className="w-3.5 h-3.5 inline mr-1.5" />
              {t('mcp.formMode')}
            </button>
            <button
              type="button"
              onClick={() => setInputMode('json')}
              className={`flex-1 py-2 px-4 text-xs font-bold rounded-lg transition-all ${
                inputMode === 'json'
                  ? 'bg-[var(--color-surface)] text-[var(--color-text)] shadow-sm'
                  : 'text-[var(--color-text-tertiary)] hover:text-[var(--color-text)]'
              }`}
            >
              <FileCode className="w-3.5 h-3.5 inline mr-1.5" />
              {t('mcp.jsonMode')}
            </button>
          </div>

          {inputMode === 'json' ? (
            <div className="space-y-3">
              <label className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-tertiary)] ml-1">
                {t('mcp.jsonConfig')}
              </label>
              <textarea
                value={jsonText}
                onChange={(e) => {
                  setJsonText(e.target.value);
                  setJsonError(null);
                }}
                className="w-full px-4 py-3 bg-[var(--color-surface-secondary)] border border-[var(--color-border)] rounded-xl focus:ring-2 focus:ring-[var(--color-accent)] outline-none text-sm font-mono leading-relaxed"
                rows={10}
                placeholder={t('mcp.jsonPlaceholder')}
              />
              {jsonError && (
                <p className="text-xs text-[var(--color-error)] flex items-center gap-1">
                  <span>⚠</span> {jsonError}
                </p>
              )}
              <p className="text-[10px] text-[var(--color-text-tertiary)] opacity-60 leading-relaxed">
                {t('mcp.jsonHint')}
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-tertiary)] ml-1">{t('mcp.serverName')}</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-4 py-3 bg-[var(--color-surface-secondary)] border border-[var(--color-border)] rounded-xl focus:ring-2 focus:ring-[var(--color-accent)] outline-none text-sm transition-all"
                  placeholder={t('mcp.serverPlaceholder')}
                  required
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-tertiary)] ml-1">{t('mcp.transportProtocol')}</label>
                <div className="relative">
                  <select
                    value={type}
                    onChange={(e) => setType(e.target.value as MCPTransportType)}
                    className="w-full px-4 py-3 bg-[var(--color-surface-secondary)] border border-[var(--color-border)] rounded-xl focus:ring-2 focus:ring-[var(--color-accent)] outline-none text-sm font-bold appearance-none cursor-pointer pr-10"
                  >
                    <option value="stdio">{t('mcp.stdio')}</option>
                    <option value="sse">{t('mcp.sse')}</option>
                    <option value="http">{t('mcp.http')}</option>
                  </select>
                  <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-[var(--color-text-tertiary)]">
                    <ChevronDown size={16} />
                  </div>
                </div>
              </div>

              {type === 'stdio' ? (
                <div className="grid grid-cols-1 gap-4 animate-slide-up">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-tertiary)] ml-1">{t('mcp.executableCommand')}</label>
                    <input
                      type="text"
                      value={command}
                      onChange={(e) => setCommand(e.target.value)}
                      className="w-full px-4 py-3 bg-[var(--color-surface-secondary)] border border-[var(--color-border)] rounded-xl focus:ring-2 focus:ring-[var(--color-accent)] outline-none text-sm font-mono"
                      placeholder={t('mcp.commandPlaceholder')}
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-tertiary)] ml-1">{t('mcp.arguments')}</label>
                    <textarea
                      rows={3}
                      value={args}
                      onChange={(e) => setArgs(e.target.value)}
                      className="w-full px-4 py-3 bg-[var(--color-surface-secondary)] border border-[var(--color-border)] rounded-xl focus:ring-2 focus:ring-[var(--color-accent)] outline-none text-sm font-mono"
                      placeholder="One argument per line, including paths with spaces"
                    />
                  </div>
                  <input className="w-full rounded border border-border p-3 bg-surface" value={cwd} onChange={e => setCwd(e.target.value)} placeholder="Optional absolute working directory" />
                </div>
              ) : (
                <div className="space-y-4 animate-slide-up">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-tertiary)] ml-1">{t('mcp.serverUrl')}</label>
                    <input
                      type="url"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      className="w-full px-4 py-3 bg-[var(--color-surface-secondary)] border border-[var(--color-border)] rounded-xl focus:ring-2 focus:ring-[var(--color-accent)] outline-none text-sm font-mono"
                      placeholder={t('mcp.urlPlaceholder')}
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-tertiary)] ml-1">Headers (optional)</label>
                    <textarea
                      value={headers}
                      onChange={(e) => setHeaders(e.target.value)}
                      className="w-full px-4 py-3 bg-[var(--color-surface-secondary)] border border-[var(--color-border)] rounded-xl focus:ring-2 focus:ring-[var(--color-accent)] outline-none text-sm font-mono"
                      placeholder={"Authorization: Bearer xxx\nX-Custom: value"}
                      rows={3}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-tertiary)] ml-1">Authentication</label>
                    <select
                      value={authType}
                      onChange={(e) => setAuthType(e.target.value as typeof authType)}
                      className="w-full px-4 py-3 bg-[var(--color-surface-secondary)] border border-[var(--color-border)] rounded-xl focus:ring-2 focus:ring-[var(--color-accent)] outline-none text-sm"
                    >
                      <option value="none">None / custom headers</option>
                      <option value="bearer">Bearer token in protected headers</option>
                      <option value="oauth">OAuth 2.1 (PKCE)</option>
                    </select>
                  </div>
                  {authType === 'oauth' && (
                    <div className="grid grid-cols-1 gap-3">
                      <input
                        type="text"
                        value={oauthClientId}
                        onChange={(e) => setOauthClientId(e.target.value)}
                        className="w-full px-4 py-3 bg-[var(--color-surface-secondary)] border border-[var(--color-border)] rounded-xl focus:ring-2 focus:ring-[var(--color-accent)] outline-none text-sm font-mono"
                        placeholder="Pre-registered client ID (optional)"
                      />
                      <input
                        type="text"
                        value={oauthScopes}
                        onChange={(e) => setOauthScopes(e.target.value)}
                        className="w-full px-4 py-3 bg-[var(--color-surface-secondary)] border border-[var(--color-border)] rounded-xl focus:ring-2 focus:ring-[var(--color-accent)] outline-none text-sm font-mono"
                        placeholder="Scopes, separated by spaces (optional)"
                      />
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-3">
                    <input
                      type="text"
                      value={toolAllow}
                      onChange={(e) => setToolAllow(e.target.value)}
                      className="w-full px-4 py-3 bg-[var(--color-surface-secondary)] border border-[var(--color-border)] rounded-xl focus:ring-2 focus:ring-[var(--color-accent)] outline-none text-sm font-mono"
                      placeholder="Allowed tools, e.g. company_* (optional)"
                    />
                    <input
                      type="text"
                      value={toolDeny}
                      onChange={(e) => setToolDeny(e.target.value)}
                      className="w-full px-4 py-3 bg-[var(--color-surface-secondary)] border border-[var(--color-border)] rounded-xl focus:ring-2 focus:ring-[var(--color-accent)] outline-none text-sm font-mono"
                      placeholder="Denied tools, e.g. *_delete (optional)"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {jsonError && <p role="alert" className="text-sm text-red-500">{jsonError}</p>}
          <div className="flex justify-end gap-3 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="px-6 py-2.5 text-sm font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text)] transition-colors"
            >
              {t('mcp.cancel')}
            </button>
            <button
              type="submit" disabled={busy}
              className="btn-primary px-8"
            >
              {t('mcp.connectServer')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
