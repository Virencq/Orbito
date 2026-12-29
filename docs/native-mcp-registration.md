# Native MCP registration

Orbito is a client of the installed JCode CLI. Registration writes the user's JCode MCP config directly; tools are always discovered and called by JCode in ACP. Existing configurations are never silently replaced or deleted. Native registration and enable/disable create a private backup before a changed write; OAuth stores and Claude Desktop are untouched. Do not share configuration backups because they may contain credentials.

## Windows example: Sellbird

1. Open Settings → MCP → Import Claude Desktop, select the existing Sellbird entry, and set the optional working directory to `E:\sellbird`. Review and approve the registration.
2. Alternatively, in chat enter: `Import Sellbird MCP from Claude Desktop with working directory E:\sellbird`. Approve the native dialog. The pattern also supports another server name and path.
3. Click the server's test button. A successful test is a one-shot connect/list/disconnect, not a live session check.
4. Start a new chat or continue the existing chat; Orbito invalidates its stale ACP sessions after configuration changes. Ask JCode to discover the server's tools using native MCP management. If a separate JCode daemon holds older configuration, use its native MCP reload or finish active work and restart it.
5. A no-write CLI check is `jcode mcp list`; `jcode mcp test sellbird` launches the server and lists tools without calling them.

The working-directory launcher is generic: the installed Orbito executable receives a special launch-only argument and runs the configured command in its absolute directory with inherited standard streams and exact argument boundaries. It is not an MCP implementation or agent execution engine. Native JCode currently has no server-specific cwd field. If Orbito is moved or uninstalled, entries pointing to that executable must be updated. Direct JCode servers with no cwd are unchanged. Remote authentication remains native JCode's responsibility; run `jcode mcp login NAME` separately if required.

Settings import only metadata for existing native entries, not credentials. The separate Claude conversation/history migration continues importing disabled connector placeholders; use the dedicated Settings import for an actual native server. Custom tool filters and OAuth client overrides are not supported by this native registration path; do not assume they are enforced.

## Regression validation

The frontend tests cover native registration, rejection without UI state changes, approved command parsing, and tool-discovery status. Native tests cover conflict preservation, real on-disk backups, argument boundaries, config aliases, BOM parsing and credential redaction. The Windows validation workflow runs these tests and builds the installer. A real JCode/Sellbird handshake and ACP tool call still require the user's installed Windows environment.
