# Orbito Architecture

## Product objective

Orbito is an independent AI workspace and agent operating system. It must not require Paperclip and must not depend on JCode for ordinary chat. Paperclip is a source of product concepts, not a runtime dependency or codebase to fork.

The application uses Tauri 2, Rust and React/TypeScript. Keep native capabilities behind adapters so the product remains portable across Windows, Linux and macOS and can retain a web deployment where supported.

## Runtime topology

```text
React UI
  -> Request Router
      -> Direct Chat Runtime (streaming provider API)
      -> Coding Runtime Adapter (JCode ACP and future adapters)
      -> Native Orbito Agent Orchestrator
          -> Project Planner / Automatic Assignment
          -> Agent Registry / Eligibility and Capability Matching
          -> Task Queue / Dependency Engine / Fair Dispatch
          -> Agent Runtime Workers / Leases / Recovery
          -> Scheduler / Heartbeats
          -> Memory / Knowledge
          -> Skills / Teaching
          -> Tools / MCP
          -> Permissions / Approvals / Budgets
  -> Normalized event stream
  -> UI + persistent sessions, projects, tasks and artifacts
```

## Three execution paths

### 1. Direct chat

Use a direct provider API for ordinary conversation, explanation, summarization and lightweight drafting. It must stream output directly into the chat UI and must not spawn JCode or create an ACP process. Provider adapters should support OpenAI-compatible APIs and provider-specific implementations where needed.

The Rust backend owns HTTP transport and secret access. Reuse HTTP clients, avoid repeated connection setup, support cancellation and normalize provider chunks into a common event model. Keep context bounded and include only relevant conversation/project context.

### 2. Coding execution

JCode CLI through ACP remains available as an optional coding adapter for repository edits, terminal work, debugging and other tasks that require an agent operating on a code workspace. Its ACP protocol stays isolated in the adapter. Other coding engines may be added through the same interface.

### 3. Native Orbito orchestration

Orbito owns multi-agent coordination. The orchestrator decomposes project objectives into tasks, selects agents and execution adapters, tracks dependencies, supervises workers, collects results and requests human approval for privileged actions. It supports background execution and scheduled heartbeats.

**Default project assignment mode: automatic.** New projects use `assignment_mode = "automatic"`. The planner analyzes objectives, constraints, deliverables and acceptance criteria, creates a minimal dependency-aware task graph, and automatically assigns ready tasks to qualified agents. Users can override individual assignments, pin/exclude agents, or switch a project to manual or approval-before-assignment mode.

Assignment follows a two-stage policy:
1. **Hard eligibility filter:** enabled/ready lifecycle, same project/organization scope, valid reporting chain, required skills, tools, runtime support, permissions, capacity and budget.
2. **Candidate ranking:** capability fit, relevant project knowledge, availability, current workload, deadline fit and estimated cost.

Each task has one accountable owner unless an explicit collaboration contract requires multiple agents. Assignment decisions include a rationale and planner revision. Persist assignment changes and dispatch through a durable, idempotent outbox. Workers claim tasks with atomic leases; assignment revisions prevent stale workers from committing after reassignment.

The queue must respect dependencies, per-agent concurrency, task priority and age. Aging and reserved recovery capacity prevent starvation. Reassignment invalidates stale queued work safely, preserves history and wakes the new owner. Worker heartbeats and lease expiry support bounded retries and crash recovery.

Automatic assignment is not automatic authorization. Tool permissions, budgets, filesystem scopes and human approval gates remain enforced for every task. If no qualified agent exists, the planner reports the capability gap rather than inventing an assignment. Ambiguous requirements, budget conflicts and sensitive actions are escalated.

See [Paperclip Orchestration Patterns Extracted for Orbito](PAPERCLIP_ORCHESTRATION_EXTRACTION.md) for the inspected source patterns and [Native Runtime Roadmap](NATIVE_RUNTIME_ROADMAP.md) for implementation milestones.

## Provider-neutral contracts

Define stable interfaces for:
- chat: stream, cancel, list/configure models
- coding: create/resume session, prompt, cancel, permission response, close
- orchestration: plan project, create/update task graph, evaluate agent eligibility, assign/reassign, claim/renew/release lease, dispatch wakeup, await dependencies, report result
- events: text delta, reasoning/status, tool start/result, assignment created/changed, worker state, approval required, completion, failure

Frontend components consume normalized events and never parse ACP or provider-specific wire messages.

## Credentials and security

- Store provider credentials using the existing OS-backed credential storage facilities.
- Do not store secrets in browser localStorage, SQLite plaintext, source files or logs.
- Scope MCP tools, filesystem access and execution permissions to the active agent/task.
- Require approval for sensitive actions according to policy.
- Record auditable execution events without recording secrets.

## Native agent platform capabilities

- Organization chart and agent roles
- Agent creation, enable/disable and runtime selection
- Project planner and automatic agent assignment by default
- Eligibility checks, capability matching and workload-aware ranking
- User overrides, project-level pin/exclude and manual assignment modes
- Task queue, dependency graph, concurrency limits and fair dispatch
- Durable assignment events, atomic leases, heartbeats and crash recovery
- Agent-specific memory and controlled shared knowledge
- Agent teaching studio for instructions, files, skills and evaluations
- Model/provider selection per agent
- Budgets, quotas, approval gates and audit trail
- MCP and other tool integrations with least-privilege access

## Existing application systems

Preserve and integrate existing Tauri shell, React UI, MCP manager, Skills, credential storage, filesystem/workspaces, projects, session/task persistence, scheduling, artifacts, settings, voice and tests. Do not replace working subsystems merely to match another product.

## Migration strategy

Implement in small, testable stages. Keep the current JCode ACP path working while the direct chat runtime is introduced. Switch ordinary chat only after provider configuration, secret storage, streaming, cancellation, persistence and error handling are tested. Then implement native orchestration incrementally, with automatic project-level assignment as the default.

## Non-goals

- Paperclip as a required service or embedded dependency
- Forking Paperclip
- JCode as the universal chat engine
- Mandatory Pi, OpenCode or Electron runtime
- Sending every user message through a coding agent
