# Orbito Desktop Development Instructions

## Product direction

Build Orbito as an independent AI workspace and agent operating system. Keep project orchestration, governance and UI native to Orbito. Delegate repository-level parallel coding to JCode's built-in swarm through a replaceable coding-runtime adapter; do not duplicate its internal worker coordinator.

Orbito is a cross-platform Tauri 2 desktop application with a React/TypeScript UI and Rust core. Keep the architecture compatible with Windows, Linux and macOS. The application must remain usable as a web app where the existing architecture supports it; native-only capabilities must be isolated behind adapters.

## Runtime principles

- JCode CLI through ACP is a coding-agent adapter, not the universal chat runtime.
- Ordinary conversation must use a direct, streaming model-provider adapter and must not launch JCode.
- Complex coding requests may use JCode ACP or another configured coding adapter.
- Autonomous work and multi-agent delegation must be handled by Orbito's native orchestrator and agent runtime.
- Keep provider, model and runtime selection behind provider-neutral interfaces.
- Never require users to install JCode just to use ordinary chat.
- Do not remove JCode support; preserve it as an optional coding execution engine.
- Do not use Pi, OpenCode or Electron as mandatory runtime foundations.

## Target architecture

React/TypeScript UI
-> request classification and routing
-> provider-neutral runtime interfaces
-> direct chat provider / coding adapter / native Orbito agent orchestrator
-> normalized streaming events
-> UI and persistent task/session state

Rust/Tauri owns native process management, secure credential access, permissions, filesystem access and platform-specific operations. Frontend code must not depend on ACP wire details or provider-specific streaming formats.

## Fast-chat requirements

- Direct provider streaming with first-token display as soon as data arrives.
- Reuse HTTP clients and connections.
- Keep credentials in the OS-backed credential store; never put API keys in frontend local storage or logs.
- Support configurable OpenAI-compatible endpoints and provider-specific adapters.
- Keep chat history/context bounded and configurable; do not resend unrelated project or agent data.
- Cancel requests cleanly and distinguish provider errors from transport errors.
- Do not create a JCode process or ACP session for ordinary chat.
- Preserve conversation persistence and existing message rendering.

## Coding-agent requirements

- Keep JCode ACP support modular and optional.
- Preserve session lifecycle, streaming, tool activity, permission requests, cancellation and error recovery.
- Coding mode and explicit agent execution may invoke JCode.
- Do not silently route ordinary chat to a coding runtime.

## Native agent operating system

Build toward:
- agent profiles, roles and organization hierarchy
- task assignment, delegation and dependency tracking
- background workers and scheduled heartbeats
- per-agent memory and shared approved knowledge
- agent teaching, skills and evaluations
- tool/MCP access scoped by permissions
- budgets, approvals and audit history
- pluggable model and execution adapters

## UI

Keep the three-region workspace:
1. Resizable left navigation sidebar.
2. Central task and conversation workspace.
3. Resizable right contextual sidebar.

Use the existing visual identity and preserve working projects, MCP, Skills, permissions, filesystem/workspaces, scheduling, task/session persistence, artifacts, settings and tests.

## English only

The application is English-only. Do not add Chinese UI strings, locale files, navigation labels, onboarding or documentation.

## Quality and safety

- Do not create mock agent behavior.
- Do not claim a feature works without testing it.
- Keep changes modular and backwards-compatible with existing local data.
- Never commit API keys, tokens, credential files or private chat exports.
- Add tests for routing decisions, provider parsing, streaming completion, cancellation and failure paths.
- Run TypeScript, Rust and build checks after major changes.
