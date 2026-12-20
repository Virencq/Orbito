# Orbito project execution

Open **Operations** in the title bar. Select a Cowork or Code project. **Ctrl+K** opens search across workspaces. Use the all-projects Inbox for blocked work, approvals and delivery results. Search includes saved conversations, project metadata, artifacts, approved agent notes, project notes, skills, tasks and execution records. It does not crawl the disk.

## Set up a team

Select existing agent profiles under Project, starting with the lead. The first profile supplies a snapshot of its prompt and runtime settings to new project runs. JCode receives team names and responsibilities as delegation context. Assignment does not prove that a worker was launched. Look at Swarm activity for actual ACP events. Compare session IDs to confirm reuse. Each background cycle closes its ACP session.

Use Memory to save a decision by key. Select All projects for global notes. Replacing a key requires confirmation. Forgetting a note removes it from future retrieval. Existing chats and run records retain their own contents. Verified runs can record a short project progress note. The coordinator receives relevant notes, recent progress and linked task context.

## Schedule work

For a substantive project request, Automatic mode asks JCode to delegate independent work early and execute authorized steps in the current turn. Worker creation remains controlled by the native JCode runtime, and the activity panel confirms actual workers only. To explicitly start a persistent multi-cycle job from project chat, enter `/run Verify the loan calculations and prepare an evidence report`. This registers the objective with the existing Operations runner using the current chat agent's captured permissions. It does not auto-convert ordinary messages into background jobs. Both scheduled and persistent runs load the saved project instructions by project ID as well as instruction files. Avoid simultaneous edits in the same workspace while a run is active.

From a project chat, enter `/workflow every 1d | Check open issues and prepare a report`. Review the draft and choose Schedule. Use `0 9 * * 1` for Monday at 09:00 local time. A scheduled workflow executes the supplied instructions in a single JCode turn. Run until done creates a separate multi-cycle job. Reuse a completed prompt from Inbox and edit it before saving a versioned global skill. Reopen an older version to create a revision.

The scheduler runs while Orbito is open or hidden in the tray. Windows sign-in launch and notifications are optional. Set a daily briefing time in System for a once-daily summary of local jobs in the all-projects Inbox. Quit and machine shutdown stop execution. A Rust clock wakes the desktop scheduler every 30 seconds. Web-only development uses a timer. Pause new runs stops dispatch without cancelling work already running.

The default is two simultaneous independent jobs. Identical or nested workspace paths, missing roots, shared projects and directly linked tasks serialize. Checks use normalized paths, not filesystem identity. Avoid aliases and junctions to shared folders. Chat and unrelated external processes do not participate in the scheduler lock.

## Completion and recovery

A persistent project run response must end with exactly one state line, using COMPLETE, CONTINUE or BLOCKED after ORBITO_PROJECT_STATE and a colon. A malformed report waits for review. Configure an expected UTF-8 file and required text before starting a project run. Orbito reads the result independently of the assistant. A matching string establishes only that narrow condition. For subjective work, builds and live services use manual review and inspect the underlying evidence. With no check configured or an unsuccessful check, review the output before accepting or sending a correction.

The cycle limit applies to a project run. Time and observed tool counts apply per cycle. The optional token limit uses reported ACP context usage. It cannot enforce a billing cap. Cancellation is best effort after events arrive. Failed project cycles that have already called tools stop for review. Interrupted runs stay paused on restart. A pending permission expires and requires review. Inspect existing changes before resuming. The application does not grant pending permissions automatically.

Project settings can require enabled stdio connector checks before execution. The checks do not reconfigure JCode, isolate its process, or grant access. JCode controls actual tool availability and permissions. Remote HTTP/SSE connector execution remains unsupported.

## Checkpoints and transfer

Select existing UTF-8 files under 1 MB in Project. Use one relative path per line. Checkpoints are saved before project work and before restoration. Checkpoint capture errors block the prompt. History offers the latest 40 snapshots for the selected project folder. Stop editing and review the file before confirming restoration. Deleted files, binary files, external services, website edits and entire repositories need their own backups.

History shows the latest 100 cycles. Full output and snapshots are stored locally in SQLite and can contain sensitive information. Avoid secrets. The local database is not encrypted by the export passphrase.

Backup exports selected groups into an authenticated encrypted .orbito file. Use a unique passphrase. Store it separately. Existing IDs win during merge. Import only your own trusted backup. Scheduling pauses, imported tasks start disabled, and Orbito reloads. Verify paths and permissions after transferring computers. Back up actual project files, global skill files and credentials separately. Credentials in vaults, run archives and checkpoints are excluded. Status export includes task names and is unencrypted.

## Local release checks

1. Run two read-only project jobs in separate folders, then a third in a nested folder. Check live state and final outputs.
2. Verify failure and success with an expected report string. Repeat without a check and confirm that only explicit acceptance finishes the job.
3. Pause a job, close to tray, quit and reopen. Confirm that unresolved permissions and interrupted work do not restart automatically.
4. Protect a disposable file with unsaved-to-Git changes. Edit it, restore a checkpoint and verify the pre-restore version is available.
5. Export a test workspace and import into a separate test profile. Verify Code and Cowork separation, duplicate handling, disabled schedules and wrong-password rejection.
6. Compare installed Windows application startup, project switching and first visible text with the same JCode model and prompt. The System tab shows local timings, not comparative CLI benchmarks.


### Native JCode swarm smoke test (Windows)

Start a new chat in a disposable project with the existing JCode provider and model. In Settings → Provider, model and reasoning, check whether JCode has a configured swarm model override. Orbito does not rewrite it or fall back to a different provider. Saving a new model or effort retires only an unused prewarmed ACP session, not a running conversation.

Send this low-cost prompt:

> Use three independent native JCode workers in parallel. Give Finance, Purchase and HR separate named worker lanes. Finance computes 17 + 25, Purchase computes 8 × 9, HR computes 100 − 37. No file edits or external tools are needed. Await all three verified reports and consolidate them, including worker identities. If any worker fails or returns no report, identify that lane; do not silently substitute a coordinator result.

Expect three distinct native worker session IDs and results 42, 72 and 63. A single spawn containing three todo items is one worker, not three workers. The roster and runtime notices continue to update while the ACP connection stays open, even between coordinator turns. Worker status reflects native events, not verification that its report is correct. Late activity outside a turn is a bounded in-memory snapshot, not a persisted conversation message.

If a scheduled coordinator finishes while a worker is still running or requiring action, Orbito preserves the partial report, pauses for review and does not certify completion or blindly retry. Closing an ACP session gives the native close request a short acknowledgement grace, then terminates the client process if necessary. Worker cleanup inside the JCode daemon remains native.

If a worker still fails, compare the same smoke test in the installed JCode CLI using the same working directory and provider/model. Record `jcode --version`, the worker IDs, native stop reasons and any relevant runtime notices. On ACP startup or stream failure, Orbito includes coarse stderr indicators and exit status when available; no raw stderr is stored. These indicators are diagnostic hints, not a confirmed cause. Inspect JCode's own diagnostics locally if the worker fails in CLI too. Do not reset provider credentials to troubleshoot this test.
