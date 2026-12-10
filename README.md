# Orbito — AI Workspace and Agent Operating System

**An independent desktop workspace for conversations, projects, tools and autonomous AI agents.**

Orbito is built with Tauri 2, Rust and React/TypeScript. Its long-term direction is a native agent operating system: direct fast chat for everyday work, optional coding-agent adapters for repository execution, and Orbito-owned orchestration for teams of specialized agents.

**Repository:** [Virencq/Orbito](https://github.com/Virencq/Orbito) · **Issues:** [GitHub Issues](https://github.com/Virencq/Orbito/issues)

## Product principles

- **Independent orchestration:** Orbito owns agent creation, project-level assignment, delegation, scheduling, memory, permissions and audit history. Coding swarms are delegated to JCode's built-in swarm through the coding adapter.
- **Fast ordinary chat:** Everyday conversations use a direct streaming model-provider adapter. They must not launch JCode CLI.
- **Optional coding agents:** JCode CLI through ACP remains a coding adapter for repository edits, debugging and terminal-based work.
- **Pluggable models:** Configure providers and models without coupling the UI to one runtime.
- **Persistent workspaces:** Keep projects, conversations, tasks, skills, MCP tools and artifacts organized.
- **Cross-platform foundation:** Tauri 2 + Rust + React/TypeScript, with Windows, Linux and macOS compatibility as a design requirement.

## Execution modes

| Mode | Intended work | Runtime |
| --- | --- | --- |
| Chat | Conversation, explanation, drafting, summarization | Direct provider API |
| Coding | Repository changes, debugging, terminal workflows | JCode ACP initially; adapter-based |
| Agent tasks | Delegated multi-step work and scheduled jobs | Native Orbito orchestrator |

The direct chat and native orchestration milestones are under development. Until they are implemented and validated, the current repository still routes the main chat flow through JCode ACP. Do not interpret the target architecture as a claim that those milestones are already shipped.

## Existing capabilities to preserve

- Tauri desktop shell and React workspace
- Projects, conversations and local persistence
- Agent profiles and prompt assembly
- MCP integrations and credential handling
- Skills management
- Task scheduling and background execution
- Permissions, approvals and audit-oriented infrastructure
- Artifacts, workspace files and voice features
- Existing tests and build tooling

## Development

Install Node.js LTS, Rust stable and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```powershell
git clone https://github.com/Virencq/Orbito.git
cd Orbito
npm ci
npm run tauri:dev
```

Build and validate:

```powershell
npm run build
npm test
npm run native:check
npm run tauri:build
```

## Architecture and roadmap

- [Architecture](docs/ARCHITECTURE.md)
- [Native runtime and fast chat roadmap](docs/NATIVE_RUNTIME_ROADMAP.md)
- [Security model](docs/security-model.md)

## Security

- Never commit API keys, tokens, authentication files or private chat exports.
- Provider credentials must use OS-backed secure storage.
- Review MCP server configuration before enabling tools that can access local files or execute commands.
- Redact credentials and private data from diagnostic logs before sharing them.

## License

See [LICENSE](LICENSE).
