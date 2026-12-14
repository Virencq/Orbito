# Cowork Desktop Development Instructions

## Project

Build a Windows-first desktop AI workspace built as a native desktop application and powered by the installed JCode CLI through JCode ACP.

## Non-negotiable runtime

- Use the installed JCode CLI.
- Use `jcode acp` for agent communication.
- Do not bundle a separate JCode runtime unless explicitly required later.
- Do not use Pi as the agent runtime.
- Do not use OpenCode.
- Do not use Electron.
- Use Tauri 2.

## Architecture

React/TypeScript UI
-> Tauri IPC
-> thin Rust ACP adapter
-> installed JCode CLI (jcode acp)

Keep the frontend independent from ACP wire details. Normalize agent events before they reach React.

### Single execution authority (owner-approved)

JCode is the sole agent execution and orchestration engine. Orbito is its lightweight desktop workspace and management client. Borrow Paperclip's management concepts, not its runtime architecture.

- JCode owns model calls, agent reasoning, native swarms, delegation, inter-agent messaging, tool execution, MCP execution and model-context management.
- Orbito owns local project organization, saved profiles, user-defined objectives and assignments, UI, history, approvals, reporting, and lightweight scheduled triggers. Forward permissions to JCode; do not silently approve tools.
- The scheduler may submit explicitly authorized jobs and track their lifecycle; it must not become a second AI coordinator, worker pool, planning engine or swarm manager.
- Registered agent profiles are records, not permanently running processes. Do not call a model on idle heartbeats, spawn a CLI process per idle agent, poll swarms continuously, or add orchestration dependencies.
- Ordinary chat must not load Operations-specific context, team hierarchy or scheduler instructions unless needed. Preserve explicit user instructions, permissions and selected project context.
- Render actual ACP events, never fabricate workers, completion, or agent persistence. Prefer JCode-native functionality when verified against the installed version and ACP contract. If a capability is missing, document the gap and prefer an upstream improvement; do not silently build a competing runtime.
- Keep existing authorized scheduled and persistent jobs working until an equivalent native implementation is verified. Do not delete working safeguards or data to simplify the adapter.

### Stabilization release gate

Freeze new features and major UI redesigns until the core Windows workflow is validated: open a folder, submit the first prompt, stream the answer, reopen the chat and confirm both messages survive. Target 30 consecutive successful sessions without message loss or duplicate chats. Compare cold and warm first visible text against the same installed JCode CLI version, model, effort, prompt, working directory and tool/instruction configuration. Record persistence, ACP startup, context, dispatch and first-output timings separately. Target median client overhead at or below one second; do not claim it is achieved without measurements.

For subsequent changes, audit existing code before adding anything: native ACP lifecycle, project delegation/task guidance injected into prompts, scheduled run lifecycle, worker roster projection, MCP configuration and unused compatibility shims. Remove duplication only with verified native support and regression coverage. Operations should eventually prioritize Running, Needs you and Done, after the stability gate passes.

## UI

Use three real application regions:

1. Resizable left navigation sidebar.
2. Central task workspace.
3. Resizable right contextual sidebar.

Both sidebars must support:

- drag resizing
- minimum and maximum widths
- collapse/expand
- persisted width/state

The visual direction is a polished Cowork-style interface:

- warm neutral surfaces
- charcoal typography
- warm orange accent
- rounded cards
- subtle borders
- restrained shadows
- generous spacing

Use original code and assets. Do not copy proprietary Claude/Anthropic source or assets.

## English only

The application is English-only.

Never add Chinese UI strings, Chinese locale files, Chinese navigation labels, Chinese onboarding or Chinese documentation.

## Existing application capabilities

Preserve functionality independent of the agent runtime, especially:

- MCP
- Skills
- permissions
- filesystem/workspaces
- scheduling
- projects
- task/session persistence
- artifact handling
- settings
- existing testing infrastructure

Replace Pi-specific runtime code with a provider-neutral JCode runtime.

## JCode ACP

The first real milestone is:

User prompt
-> UI
-> Tauri IPC
-> Rust
-> `jcode acp`
-> streamed ACP events
-> Rust normalization
-> UI

Support the ACP lifecycle required by JCode, including initialization, session creation/resume, prompting, cancellation, configuration/model changes, tool activity, permissions and errors.

## Quality

- Do not create mock agent behavior.
- Do not claim a feature works without testing it.
- Keep changes modular.
- Prefer small commits.
- Run TypeScript/Rust/build checks after major changes.
- Preserve existing working functionality unless it conflicts with JCode.
