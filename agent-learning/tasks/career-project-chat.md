# Resume projects in Agent Learning

## Accepted scope

Resume optimization is a project in the existing Agent Learning chat. Use the native session/message persistence and SSE transport, ordinary chat layout and composer, stop/retry/history. Add/delete projects and sessions. Display the full original resume title without a document extension. Retain one-question coaching, factual draft confirmation, additional supplements and latest Word download.

## TaskStartSnapshot

- Checkout: D:/knownai; main HEAD 6b14602eead665ba1c7f35e6884c3b21a65927be; main index absent (pre-existing).
- Rollback: cfe2613fe13f6cf194ccd9d7d83c133bdaa55c1a, codex/backup-before-career-project-chat-20261116.
- Snapshot manifest/index: .local-preview/career-project-chat-20261116/baseline.json and baseline.index.
- Coordinator owns Git mutations. Other tasks share checkout; stage only this task's files through an isolated index. Never reset main checkout/index.

## Evidence / root cause

CareerModel used streaming:false and invoke(); career API awaited response.json(). CareerCoach retained its composer until full model/validation success, and task messages were saved only after that success. Sidebar hard-coded a career list, without a project entity; title came from the first JD line. Existing Agent Learning already owns ordinary sessions/messages/SSE and composer mechanisms.

## Implementation plan

1. Add project ownership and career-to-native-session association with non-destructive migration. Use the existing session/message APIs as the canonical chat history; preserve career fact references and domain state. Preserve user turns independently of model completion; retry idempotently.
2. Stream actual model response chunks via shared Agent Learning SSE infrastructure. Expose only public response content; validate structured facts/drafts before committing resume updates. Keep cancellation, errors and incomplete output recoverable.
3. Integrate project CRUD/sidebar and native session routes. Share SSE parsing and composer behavior with ordinary chat. Sent text leaves composer on submission; errors/retry belong to the message, not automatic input restoration. Keep domain review/download controls inline in this chat.
4. Verify with isolated synthetic model/database: incremental chunks before completion, failure/cancel/retry persistence and no duplicates, project CRUD/migration/title, ordinary chat regression and final Word flow. Run service tests, browser tests and build. Independent spec review then quality review.
5. Back up local DB, restart only the matching learning service, read back health and Git snapshot. Record verified scope and remaining limitations.

## Non-goals

No new standalone page; no new real model calls with user resume data; no deletion of uploaded resume source/workspace on project deletion; no changes to unrelated jobs/interview tasks. No fabricated timer-based typing.

## Checkpoint

Implementation and independent spec/quality reviews passed. TDD route: proportional regression tests; no strict red/green requirement.

## Implemented boundaries

- `chat_projects` associates native sessions with projects. Career sessions retain the original complete resume title, with only the document extension removed. Project/session deletion is owner scoped and blocked during generation; uploaded resumes and learning workspaces are not deleted.
- `/chat/call` dispatches the career business scene through the existing SSE writer. The provider uses `model.stream`; an incremental JSON lexer emits only public reflection/question text. Facts, draft bodies and hidden reasoning are never sent as streaming prose.
- Shared frontend SSE parsing, parent session state/controllers, native message history, composer and scrolling serve ordinary chat and the career scene. The composer clears on send; retry retains a failed outgoing message without copying it into the input.
- User acceptance commits before provider/configuration access. Canonical native messages persist partial replies individually. Stable career IDs preserve fact citations and make retries idempotent. Failed attempts may be followed by a new clarification.
- Shared compatibility normalization repairs legacy closing prompts before native projection, without changing resume/fact versions. Older detail responses cannot replace newer committed state. Accepting an additional answer invalidates the previous final download, including on cancellation/error.

## Reviews and checks

- Spec review found a legacy completed-task closing question missing from native history. Repaired in `careerCompatibility.ts`, verified exactly once across reads/reopen. Final SPEC PASS.
- Quality review independently reproduced stale detail response overwrite, lost optimistic answer on repeated pre-acceptance failure, and stale final download after failed supplements. All fixed; independent controlled reproductions and added browser/service regressions passed. Final QUALITY PASS.
- Service: final 91/91 passed, including compilation. Evidence is `.local-preview/career-project-chat-20261116/service-complete-verified.log`.
- Browser: final combined 53/53 passed. Evidence is `.local-preview/career-project-chat-20261116/browser-release.log`.
- Final production build passed. Evidence is `.local-preview/career-project-chat-20261116/build-release.log`.
- No real model/provider requests with user materials. All behavior tests use synthetic responses and isolated databases. Actual provider prose/latency and Word/WPS visual rendering remain outside this verification.

## Local data and rollback

- Atomic SQLite backup before service update: `agent-learning/server/.local/backups/before-career-project-chat-20261116.sqlite` (ignored by Git).
- Restarted only the positively identified learning service (`server/dist/server.js`); 5186 same-origin health returned healthy.
- Readback: SQLite integrity OK; original 6 ordinary-chat messages preserved, existing career resume/facts/drafts/versions unchanged; 1 career task linked to its project/native session with all 9 career messages mirrored and the original resume name. Evidence: ignored `data-backup.json` and `migration-check.json` in the task verification folder.
- Source rollback remains `codex/backup-before-career-project-chat-20261116` at `cfe2613fe13f6cf194ccd9d7d83c133bdaa55c1a`. Root main HEAD/index remain untouched. Do not reset the shared checkout wholesale; restore only task-owned source paths from this ref. If restoring the database, stop the matching service first and preserve any newer user records before using the atomic backup.

## Follow-up integration and understandable guidance (2026-11-17)

- The user reported that internal validator notices such as the draft/block mismatch did not explain what happened. `careerErrors.ts` now maps typed failures to public cause/action guidance at REST and SSE boundaries. Validators retain their diagnostic messages on the server. The saved-answer sentence requires a matching persisted pending request and user message. Rejected pre-acceptance requests and atomic REST failures do not make this claim.
- Recovery originally raced the native workspace load. The bridge now waits for that load, uses the native queue for explicit application, and waits for queue success before navigation. A saved resume opens even when its coaching project/task was deleted. A missing restoration is exposed only after queue success, so failures remain retryable. Existing editor content retains precedence, including manual changes.
- The shared native storage contract was changed by another task to page-scoped editing plus explicit library retention. This task follows that owner and does not add persistence. `optimizationStore` has no durable last-application receipt. Exact per-round undo stays available during the current page session. Recovery does not invent an original-to-current undo and label it as the last round.
- Review reproduced a lost-acknowledgement case where GET recovered a persisted user message but the optimistic bubble remained. A shared `receiveTask` now handles accepted state from SSE and GET. Only an explicit typed stale rejection changes retry revision. A lost successful response replays its original idempotent receipt, preserving request identity.
- Root service verification passed 89/89, including server compilation. Evidence is `service-20261117.log`. Six direct browser regressions passed for pre-acceptance disconnect, stale rejection, lost completed response, lost acceptance response, wrong draft section and unsupported numbers. Evidence is `browser-retry-complete.log`. The first two added friendly-error browser failures were exact accessible-name and evidence-quote selector issues, corrected without weakening the behavioral assertions.
- Narrow independent SPEC PASS includes a source-level reproduction/readback of lost acknowledgement, with one persisted and one displayed answer after repair. Final quality review and the combined suite are recorded in the final verification receipt below.

## Final verification receipt

- Independent quality review reproduced a failed accepted answer being retried after another page had superseded it. The existing task JSON now retains an optional exact `requestId` on accepted user answers. Existing pending tasks backfill this association from their known user message before replacement. Successful receipts retain precedence. A superseded accepted request receives typed guidance before revision checks, including if a caller retries with a newer revision. It does not create another answer or model request.
- Shared frontend acceptance handling reads this canonical association from SSE and recovery GET. A stale unaccepted send can retry at the current revision. An accepted superseded operation clears its old retry and displays the latest conversation. Independent review reproduced four timing and legacy variants, all preserving one original answer and two total model invocations for the original attempt plus the later clarification.
- Final independent SPEC PASS and QUALITY PASS. Root service checks passed 91/91, browser checks passed 53/53, and production build exited 0. Synthetic checks cover ordinary chat, resume editing, project management, factual validation, lost acknowledgement, stale revisions, superseded replies, downloads and restoration. Browser test-server teardown prints an npm lifecycle cancellation after all cases pass; Playwright itself exits 0.
- The live learning service was updated only after matching its executable/command and confirming no active connections. Atomic backup is `agent-learning/server/.local/backups/before-career-final-20261117T130906Z.sqlite`. Readback found integrity OK, original records and resume/facts/drafts/versions preserved. Startup restored one already saved native partial reply into the task snapshot. Evidence is ignored `before-final-service.json` and `after-final-service.json`.
- Existing REST operations remain compatibility entry points until their callers migrate. They share the runtime and validators with the native SSE scene. No additional editor persistence owner or guessed durable undo history was introduced.
- Verification confidence is B. Provider prose/latency and visual rendering in Word/WPS were not exercised. Current-page per-round undo follows the existing editor contract. Project task versions and final Word remain available through the saved conversation.
- The task source snapshot is retained on `codex/career-project-chat-20261116`. Its parent is the rollback ref above. Only the 31 task-manifest paths are staged with an isolated index. Main HEAD and its pre-existing absent index are preserved. Unrelated shared-checkout changes remain outside this snapshot. The ignored final Git receipt records the exact commit and task delta.
