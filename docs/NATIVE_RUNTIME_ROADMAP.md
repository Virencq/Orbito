# Native Runtime and Fast Chat Roadmap

Status: architecture approved; first native workforce UI slice committed; direct runtime migration and native orchestration remain incomplete.

## Current baseline (verified from repository)

- Tauri 2 + Rust desktop backend and React/TypeScript frontend.
- ChatView currently creates/reuses a JCode ACP session and sends prompts through the JCode client.
- Rust registers JCode ACP commands as the primary chat execution path.
- Existing project, agent profile, skill, MCP, task, scheduler, persistence and performance diagnostic systems should be retained.
- JCode ACP has useful streaming, cancellation and permission handling that should remain available for coding work.

## Implementation progress — 10 December 2026

- Added an AI Workforce entry to the existing Cowork navigation.
- Added a Workforce dashboard backed by the existing agent and scheduled-task stores.
- Added agent creation from the dashboard while preserving existing agent profiles and data.
- Added roster selection, task status summaries and a handoff to the existing task manager.
- Added an agent Teaching Studio for operating rules and identity, plus candidate knowledge notes with explicit approve/reject review.
- The dashboard explicitly labels the native multi-agent runtime as pending; it does not claim that delegation, independent workers or provider-neutral execution are already live.
- No runtime execution path was changed in this UI slice. Ordinary chat still uses JCode ACP and scheduled tasks still execute through the existing JCode-based task runner.

## Target behavior

| Request class | Runtime | Starts JCode? |
| --- | --- | --- |
| Conversation, explanation, drafting | Direct chat provider | No |
| Summarization and lightweight analysis | Direct chat provider + approved tools | No |
| Code snippet or code explanation | Direct chat provider | No |
| Repository edits, debugging, terminal work | Coding adapter (JCode ACP initially) | Yes, when selected |
| Multi-step delegated work | Native Orbito orchestrator | Only if a delegated coding task needs it |
| Scheduled agent work | Native scheduler/orchestrator | Depends on selected task runtime |

## Milestone 1 — Provider and credential foundation

- Define provider configuration: provider ID, base URL, model ID, API mode and non-secret options.
- Add secure provider secret get/set/delete through the OS credential store.
- Support OpenAI-compatible chat-completions streaming first; isolate provider-specific differences.
- Keep keys out of frontend persistence, logs and diagnostic payloads.
- Add settings UI for endpoint, model and credential validation.
- Tests: credential redaction, configuration validation, HTTP errors, malformed chunks.

Acceptance: a configured provider can be validated without launching JCode.

## Milestone 2 — Direct streaming chat runtime

- Add a Rust-managed reusable HTTP client.
- Implement streaming response parsing and normalized text/status/error events.
- Add cancellation and request lifecycle handling.
- Reuse existing conversation persistence and rendering.
- Preserve attachments only where the selected provider supports them.
- Do not silently fall back to JCode if direct chat is unavailable; show a clear setup/provider error.

Acceptance: ordinary chat produces first text from the direct provider and no JCode ACP process is started. Verify with an integration test or instrumented runtime test.

## Milestone 3 — Request router

- Add explicit execution intent: chat, coding, agent task.
- Start with deterministic rules and user-selected mode; avoid an expensive LLM classifier on every message.
- Permit automatic routing only when confidence is high; ambiguous requests stay in chat or ask for mode selection.
- Provide a visible execution-mode indicator and manual override.
- Record routing decisions for diagnostics without logging message secrets.

Acceptance: routing tests prove simple conversation never calls JCode and coding tasks can select the coding adapter.

## Milestone 4 — Coding adapter boundary

- Rename frontend-facing abstractions from JCode-specific to provider-neutral coding runtime interfaces.
- Keep existing ACP transport and permissions behind JCode adapter.
- Preserve session resume/recovery, cancellation and tool events.
- Add adapter conformance tests.

Acceptance: existing coding workflow remains functional while ChatView no longer imports JCode-specific APIs for direct chat.

## Milestone 5 — Native Orbito orchestrator and automatic assignment

Default: `assignment_mode = "automatic"` for new projects. Manual and approval-before-assignment are explicit overrides.

Implementation sequence:
1. **Agent registry and eligibility:** derive assignability from lifecycle state, project/org scope, reporting-chain integrity, skills, tool grants, runtime support, capacity and budget. Hard failures exclude an agent; they are not merely ranking penalties.
2. **Project planner:** turn objective, constraints, deliverables and acceptance criteria into a minimal task graph. Each task has one accountable owner, acceptance criteria, required capabilities, risk, estimate and dependencies. Split only for separate ownership, genuine parallelism, dependencies or independent review.
3. **Automatic matcher:** rank eligible agents by capability fit, project context, availability, workload, deadline suitability and cost. Record the selection rationale and planner revision.
4. **Durable assignment dispatch:** persist assignment and an outbox event atomically; deliver idempotent worker wakeups with bounded task context. Assignment is not complete until a worker claim is accepted or the task is visibly queued.
5. **Safe claims and reassignment:** use atomic task leases and assignment revisions. Reassignment cancels/releases stale queued claims, preserves history, wakes the new owner and prevents old workers from committing stale results.
6. **Fair scheduler:** enforce per-agent/org concurrency, dependency readiness, priority and queue age. Add aging and reserved recovery capacity to prevent starvation.
7. **Heartbeat and recovery:** renew leases, detect expired workers, classify retryable versus configuration failures, apply bounded backoff and recover only after checking side effects and task state.
8. **Governance:** maintain permission scopes, budget ceilings, approvals and audit history. Automatic assignment never bypasses authorization.
9. **Project controls:** expose active team, assignments, rationale, task dependencies, pin/exclude, per-task override and project-level mode changes. Report missing capabilities instead of fabricating an assignment.

Tests must cover eligibility/lifecycle/org-chain rejection, ranking determinism, idempotent planning/dispatch, dependency blocking, concurrency, fairness/aging, lease expiry, crash recovery, reassignment races, stale worker commits, permission boundaries and audit records.

Acceptance: multiple agents can execute independent tasks, coordinate dependencies, report outcomes and recover safely from worker interruption; a newly created project automatically receives a justified team/assignment plan when qualified agents exist.

## Paperclip extraction reference

The detailed source inspection and translated patterns are documented in [PAPERCLIP_ORCHESTRATION_EXTRACTION.md](PAPERCLIP_ORCHESTRATION_EXTRACTION.md). Orbito adopts the concepts—eligibility gates, minimal task decomposition, durable assignment wakeups, fair queues, leases, heartbeats, safe reassignment and recovery—not Paperclip's server, schema or runtime.

## Performance requirements

Measure submit-to-first-token, total response time, session setup time, provider connection reuse and cancellation latency. Compare direct chat against the current JCode path using the same provider/model where possible. Do not claim a speedup without measurements.

## Compatibility and migration

- Keep existing local chat/session data readable.
- Existing JCode sessions remain available in coding mode.
- Do not remove current MCP, Skills, projects, scheduling, voice, artifacts or permissions.
- Never require JCode installation for ordinary chat after Milestone 2.
- Keep Windows, Linux and macOS support in scope.
