# Persistent Project Execution

Orbito supports project-level runs for both Cowork projects and Code projects.

## Starting a run

Use **Run until done** from the project workspace. The run stores the project ID, goal, optional acceptance criteria, workspace folder, and JCode swarm preference. It is independent of the currently selected chat session.

## Execution lifecycle

1. Orbito persists the project run before starting the first JCode ACP session.
2. JCode inspects the current workspace, performs work, and runs relevant checks.
3. At the end of each cycle, JCode emits one control line:
   - `ORBITO_PROJECT_STATE: COMPLETE` only when the acceptance criteria are satisfied and verified.
   - `ORBITO_PROJECT_STATE: CONTINUE` when work or verification remains.
   - `ORBITO_PROJECT_STATE: BLOCKED` when user input, approval, credentials, or an external dependency is required.
4. A continuing run is persisted and queued for another cycle. Recent outputs are supplied as context, while the workspace itself remains the source of truth.
5. A blocked run is surfaced in the project UI. The user can answer and resume it.
6. Tool permission requests are surfaced with explicit Approve/Deny controls; Orbito never auto-approves them.
7. A completed run is stopped and its final result is delivered to chat.

## Recovery and controls

- The task scheduler checks for due project runs every 30 seconds while Orbito is running.
- If Orbito closes during a run, startup recovery returns the run to the queue.
- Transient execution failures are retried with bounded exponential backoff.
- Runs can be paused and resumed from the project workspace.
- A high continuation ceiling prevents accidental unbounded loops; a run can be resumed after it is reached.
- Project runs use the project's JCode swarm setting: Automatic by default, or Request workers.

## Runtime boundary

JCode owns coding execution and its internal swarm workers. Orbito owns the durable project-run record, retry/recovery lifecycle, user interaction, and project-level progress.

**Availability note:** This scheduler runs inside the Orbito application. It resumes persisted work when Orbito is opened again, but it does not execute while the application and machine are shut down.

## Verify worker reuse

Select **Request workers** and ask for two independent deliverables, such as a page metadata table and a draft homepage introduction. Specify read-only access. Hover over a worker in **Swarm activity** to see its JCode session ID. A spawn request alone does not confirm a worker.

In the same chat, ask the coordinator to give the idle metadata worker a follow-up task. Compare the ID on the next live update. A matching name alone does not establish reuse. JCode controls worker availability and can stop workers. Orbito requests reuse only when the runtime supports it. The terminal preset `/effort swarm` is not an ACP provider effort setting.

Background workers are shown during their own execution cycle. Each **Run until done** cycle opens a fresh ACP session and closes it at the end. Project progress can survive a restart without retaining worker sessions.
