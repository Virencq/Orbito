# Paperclip Orchestration Patterns Extracted for Orbito

This document records architecture patterns inspected in the upstream MIT-licensed `paperclipai/paperclip` repository on 10 December 2026. It is an engineering extraction, not a proposal to embed, fork, or depend on Paperclip. Orbito will implement its own Rust-native equivalents using its existing data stores and runtime adapters.

## Patterns worth adopting

### 1. Agent eligibility is a hard gate, not just a ranking score

Paperclip's `agent-assignability` service checks more than whether an agent exists. It validates company/tenant scope, lifecycle state, pending approval, and the health of the reporting chain (including missing, terminated, cyclic, or invalid ancestors).

**Orbito application:** assignment first filters agents by enabled/ready lifecycle state, project/org scope, required capabilities, permissions, runtime availability and valid manager/org chain. Only eligible agents enter ranking. An agent that fails a hard gate must never win because of a high skill score.

### 2. Planning should create a dependency-aware task graph

Paperclip's task-planning guidance emphasizes a clear outcome, constraints, approach, uncertainty and verification. It advises keeping work under one owner unless a separate owner, parallel output, dependency or independent review justifies splitting it.

**Orbito application:** the project planner creates the smallest useful task graph. Each task has an outcome, acceptance criteria, required skills/tools, risk, estimated effort, dependencies and one accountable owner. Create child tasks only for real parallelism, distinct ownership, dependencies or independent review—not to manufacture activity.

### 3. Assignment is an execution event, not just a database field

Paperclip's issue-assignment wakeup path wakes the newly assigned agent with task context, mutation reason and an idempotency key. Reassignment also needs to cancel or release stale queued work for the old owner and wake the new owner.

**Orbito application:** an assignment transaction persists the owner and assignment revision, then emits a durable outbox event. A dispatcher wakes the assigned worker with a bounded task context. Repeated delivery is idempotent. Reassignment invalidates the old lease/queued claim, preserves history, and schedules the new owner.

### 4. Agent concurrency and queue fairness matter

Paperclip's heartbeat internals describe per-agent concurrency limits, ordered queued work, priority tiers, aging for old work and a reserved share for recovery work. This prevents a continuously replenished high-priority stream from starving old tasks or recovery.

**Orbito application:** enforce per-agent and organization concurrency limits. Queue order combines user urgency, task priority, readiness and age. Add aging so waiting tasks rise over time, and reserve bounded capacity for retries/recovery. Avoid global priority rules that let one project starve another.

### 5. Worker lifecycle needs durable leases and recovery

Paperclip's heartbeat design has durable run records, queued/running/terminal states, concurrency-aware dispatch, orphan recovery, cancellation and cleanup gates. It distinguishes transient runtime failures from configuration failures that require human repair.

**Orbito application:** workers claim tasks atomically with leases. Heartbeats renew leases. Expired leases become recoverable only after checking the worker/run state and side effects. Persist attempts and typed failure reasons. Retry transient failures with bounded backoff; pause and request human repair for missing credentials, unavailable capabilities or invalid configuration.

### 6. Reassignment must be race-safe

Paperclip tests cover reassignment while an old run is queued and ensure the stale run is canceled and the new assignee is woken without disturbing unrelated queued work.

**Orbito application:** assignment changes use optimistic assignment revisions plus transactional compare-and-swap. A worker must present the current task revision and lease token before starting or committing results. Old workers cannot overwrite results after reassignment.

### 7. Planning and execution remain distinct

Paperclip's planning skill does not create child tasks or impose an approval gate for every small action. It respects explicit planning/approval requirements and converts plans into tasks when delegation is justified.

**Orbito application:** a plan is a versioned proposal. Automatic assignment is the default after planning is sufficiently clear. Ask for user input only when requirements are ambiguous, no qualified agent exists, budget/risk policy is exceeded, or an action requires approval.

## Orbito automatic project assignment — default policy

`assignment_mode = "automatic"` is the default for every new project.

1. Analyze project objective, constraints, deliverables and acceptance criteria.
2. Build or update a minimal dependency graph.
3. Resolve project-pinned and excluded agents.
4. Apply hard eligibility checks (status, scope, org-chain integrity, skills, tools, runtime, permissions, capacity).
5. Rank eligible agents by capability fit, relevant project knowledge, availability, workload, deadline fit and cost.
6. Assign each ready task to one accountable agent; use parallel assignments only where the task graph supports independent work.
7. Persist assignment rationale, planner revision, agent, task revision and timestamp.
8. Dispatch durable, idempotent wakeups to assigned agents.
9. Monitor leases, heartbeats, dependencies and completion; rebalance only unstarted or safely recoverable work.
10. Escalate missing skills, unavailable workers, ambiguous scope, budget conflicts and approval-required actions.

Users can override individual assignments, pin/exclude agents, or change a project to manual/approval-before-assignment. These are overrides; automatic remains the default.

## Required invariants

- No assignment to disabled, pending-approval, terminated, out-of-scope or permission-incompatible agents.
- Exactly one active owner per task unless the task explicitly defines a multi-agent collaboration contract.
- At most one valid active lease per task.
- Assignment and dispatch are idempotent.
- A stale worker cannot commit after assignment revision changes.
- Dependencies must be satisfied before a blocked task is dispatched.
- Queue aging and recovery capacity prevent starvation.
- Retries are bounded and typed; configuration failures do not spin.
- Automatic assignment never bypasses tool permissions, budgets or human approval gates.
- Persist an audit trail for plan revisions, assignment decisions, overrides, retries and reassignments.

## Source files inspected

- `server/src/services/agent-assignability.ts`
- `server/src/services/issue-assignment-wakeup.ts`
- `server/src/services/chat-task-assignment.ts`
- `server/src/__tests__/issue-reassignment-queued-run.test.ts`
- `doc/heartbeat-internals.md`
- `packages/skills-catalog/catalog/bundled/paperclip-operations/task-planning/SKILL.md`

Upstream: https://github.com/paperclipai/paperclip

## Explicitly not copied

- Paperclip's TypeScript server, database schema, adapter/runtime implementation or UI.
- Paperclip-specific company/issue/heartbeat data models.
- Any runtime dependency on Paperclip.

These patterns are translated into Orbito's existing Tauri/Rust/React architecture and must be validated with Orbito-specific tests.
