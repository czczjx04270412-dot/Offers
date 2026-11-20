# Career topic control and supplement progress

## Accepted behavior

The user requested a side rail with one gray horizontal mark per supplement item. Hovering or focusing a mark identifies its item. A confirmed completed item turns green. The rail describes supplement progress rather than scrolling to old messages. Preserve the existing Agent Learning chat, live SSE, composer and project/session behavior.

The user also authorized repairing the diagnosed topic drift. Model wording and topic identifiers currently diverge from the server-owned active topic. Streamed question text is displayed before the final topic validation. The same failure is incorrectly presented as incomplete output. Keep one question at a time, factual evidence validation, explicit draft confirmation and server-owned transition to the next item.

## TaskStartSnapshot

- Root checkout D:/knownai, shared with other work. Main HEAD remains 6b14602eead665ba1c7f35e6884c3b21a65927be and its index was already absent.
- The scoped rollback branch is codex/backup-before-career-topic-progress-20261117. Exact SHA and captured paths are in ignored .local-preview/career-topic-progress-20261117/baseline.json.
- Root coordinator owns Git lifecycle and live-service updates. Stage only task paths via an isolated index. Preserve existing records and unrelated native editor/jobs changes.

## Implementation and verification

1. Repair topic control at the model/context and domain-validation boundary. Give the model an authoritative current topic, maintain evidence/confirmation guards, and avoid displaying an invalid next-topic question. Handle old tasks and saved retries without deleting user facts or forcing a reset. Add focused synthetic regression evidence for the original wrong-topic failure and confirmation-before-advance.
2. Render a small side rail from the actual supplement queue. Completion derives from confirmed content, while skipped/no-experience items keep a distinct non-completed state. Support keyboard focus, mobile access and long queues without covering chat controls.
3. Run service tests, focused browser regression and frontend build. Independent spec review followed by quality review. Back up data before updating the matched live service, then save a scoped source snapshot.

## Diagnosis and change necessity

- Direct evidence includes repeated topic-mismatch server diagnostics, a saved active topic about development languages paired with document questions, and synthetic reproduction of wrong-topic streamed text followed by invalid_output. Reusing the current identifier with an unrelated question passes the old identifier-only guard.
- The shared model/domain boundary owns question generation and progression. Relaxing the identifier guard would accept incorrect topic/fact associations. Context and progression need correction there. UI marks need a frontend component consuming that canonical task state.
- Decision is code-change. TDD uses proportional regression evidence. No real provider requests with user materials, no new editor persistence owner and no wholesale data reset.

## Checkpoint

Implementation complete. Verification and local update receipts follow.

## Implemented boundaries and review

- `careerTopic.ts` owns the existing agenda and focused model context. Interview calls receive the active objective, relevant BODY and current-topic user evidence. Reassessment keeps the fixed full scoring rubric. New validated followups carry an optional server-issued scope marker so short replies retain their question referent. Legacy unmarked questions rebuild their input goal from the canonical item without changing saved history or facts.
- `CareerVisibleStream` emits reflection tokens. The domain publishes question text once only after complete topic, evidence, number and BODY checks. A wrong topic identifier receives one corrective invocation within the same request. Exhaustion uses dedicated topic guidance. It does not advance the item or add another user answer. Identifier comparison preserves the existing trimmed-string schema behavior.
- The side rail uses the actual fact-gap queue. If absent, it uses the original eligible requirement queue, including non-hard mismatches and excluding fixed hard mismatches. Stable items do not disappear when a score changes. Green requires completed, confirmed evidence and no skip flag. Draft review and skipped items stay gray. Hover, focus and mobile tap identify each item through a single tooltip. Mobile reserves a narrow column, and long lists can scroll within the rail.
- Independent SPEC PASS. Quality review reproduced an omitted non-hard mismatch in the fallback rail and a valid padded topic ID treated as a different topic. Both received owner-level fixes and focused regression evidence. Final quality readback is recorded with the checks below.

## Verification

- Final root service run passed 100/100, including the start/multi-turn/replay whitespace case (`service-final.log`).
- Full ordinary chat, resume workflow and coaching browser suite passed 56/56 (`browser-full.log`). After the rail predicate compatibility fix, both the nine-item scenario and the new non-hard/hard mismatch scenario passed (`browser-rail-compat.log`). The added scenarios verify gray/review/green states, skip, reload, hover/focus/tap, mobile boundaries, bounded correction and retained answers.
- Production build passed (`build-verified.log`). Both independent reviews passed after the two compatibility fixes. All model responses used synthetic providers and isolated databases. No real user conversation was resubmitted during verification.
- Residual model risk remains semantic prose carrying the correct topic ID. The focused objective and prompt constrain this behavior, while deterministic guards enforce identifiers, evidence and progression. Initial reflection text can briefly precede correction. Unvalidated question text is held at the model boundary.

## Rollback and ownership

- Restore only task paths from `codex/backup-before-career-topic-progress-20261117`, preserving newer unrelated checkout changes. Exact before/final commits, final checks, backup and health readback are saved under ignored `.local-preview/career-topic-progress-20261117/`.
- Existing data and native editor persistence remain under their current owners. Old request receipts and accepted user identity stay in the shared chat runtime. No task reset or destructive migration was added.
- Backed up live SQLite to `server/.local/backups/before-topic-progress-20261117T142856Z.sqlite`, matched the learning service process and checked for active connections before its update. Same-origin health returned healthy. Integrity and original-record preservation are recorded in ignored `data-before.json` / `data-after.json`. The final source snapshot is retained on `codex/career-topic-progress-20261117`; exact SHA and task-clean readback are in ignored `result.json`.
