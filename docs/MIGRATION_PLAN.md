# Orbito Runtime and Agent OS Migration Plan

## Phase 1 — Product foundation

1. Preserve the existing Tauri 2 / Rust / React application.
2. Preserve MCP, Skills, permissions, filesystem/workspaces, projects, tasks, sessions, scheduling, artifacts, voice and tests.
3. Keep JCode ACP as an optional coding adapter.
4. Establish provider-neutral chat, coding and orchestration interfaces.
5. Keep all UI resources English-only.

## Phase 2 — Direct chat runtime

Implement a Rust-managed, streaming provider adapter for ordinary conversation.

Requirements:
- OpenAI-compatible chat-completions streaming as the first provider protocol.
- Secure API-key storage through the OS credential store.
- Reusable HTTP client and connection pooling.
- Normalized text, status, completion and error events.
- Request cancellation and timeouts.
- Bounded conversation context and selective project context.
- No JCode process or ACP session for ordinary chat.
- Clear provider setup errors; never silently fall back to JCode.

Acceptance: a configured provider can answer a normal chat prompt with streaming output while tests verify that JCode is not invoked.

## Phase 3 — Request router

Classify work into:
- Chat: ordinary conversation, explanations, drafting, summaries and lightweight analysis.
- Coding: repository edits, debugging, terminal and codebase execution.
- Agent task: delegated multi-step work, background jobs and scheduled execution.

Start with deterministic rules and explicit user mode selection. Do not call a slow LLM classifier for every message. Provide a visible mode indicator and manual override.

Acceptance: routing tests prove that normal chat selects direct chat and coding requests can select the JCode adapter.

## Phase 4 — Coding adapter

Keep JCode ACP behind a provider-neutral coding interface:
- create/resume session
- prompt and streaming events
- cancel and close
- permission approval/denial
- model/configuration where supported
- process recovery and diagnostics

Do not remove existing JCode features or require JCode for ordinary chat.

Acceptance: existing coding workflows continue to pass their tests independently of direct chat.

## Phase 5 — Native Orbito agent orchestrator

Build Orbito-owned orchestration:
- agent registry, roles and organization chart
- task queue with atomic claims, leases and recovery
- assignment, delegation, dependencies and result handoff
- background workers and scheduled heartbeats
- per-agent memory and controlled shared knowledge
- agent teaching studio: instructions, files, skills and evaluations
- model/provider/runtime selection per agent
- budgets, quotas, approval gates and audit history
- least-privilege MCP and tool access

Acceptance: multiple agents can execute independent tasks, coordinate dependencies, report outcomes and recover from worker interruption.

## Phase 6 — Unified UI

Expose Chat, Coding and Agent Tasks through one workspace. Show the selected execution mode, live streaming, tool activity, approvals, task status and final artifacts. Allow manual mode override without exposing protocol-specific implementation details.

## Phase 7 — Validation and release

Validate Windows, Linux and macOS where supported:
- direct chat provider setup and secret storage
- first-token streaming and connection reuse
- cancellation, timeout and provider failure
- context limits and persistence
- ordinary chat never starts JCode
- coding mode ACP startup, prompt, streaming, permissions, resume and cancellation
- agent task assignment, concurrency, dependencies and crash recovery
- MCP, Skills, scheduler, projects, voice, artifacts and existing data migration
- TypeScript, Rust, unit, integration and packaged build checks

## Definition of done

Orbito is not considered migrated until ordinary chat runs directly through a provider without JCode, coding remains available through the adapter, and native orchestration can reliably coordinate multiple agents. Architecture documents alone do not satisfy these acceptance criteria.
