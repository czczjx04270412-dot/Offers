# Interview review to Agent Learning

The user approved connecting the v1.0 interview handoff. A review opens a real learning chat for the selected task. The chat starts with one diagnostic question and keeps a link to the report, the selected evidence and the saved source transcript.

Source baselines are `4a897db` in KNOWVIA and `d634f47` in the independent interview repository. The coordinator stages only scoped paths using isolated indexes. Existing chat, résumé, reports and downloads remain compatible.

1. Expose a source-verified read through the report's existing learning export. Match the authenticated interview user to the persisted session owner using the existing server-to-server history secret. In the explicitly enabled loopback-only anonymous mode, only ownerless local sessions qualify. Keep current report versions and selection checks.
2. The learning service accepts IDs only, requests the trusted export over the fixed loopback bridge with the interview auth cookie, and validates the v1 contract. Store the full snapshot atomically with a native project/session and its diagnostic opening. Deduplicate by learning owner, session, revision and selected task. Deleting the chat removes its local snapshot.
3. Bind the selected task to an interview teaching skill by category. Use the native composer/history/SSE. Send the selected task, compact role context and its evidence to the tutor. The source transcript stays available in a details view. The tutor works through diagnosis, one exercise and feedback against the success criteria without external tools.
4. Add the report's localized learning action and preserve JSON download. Verify ownership, stale source versions, deduplication, persistence, prompt scoping and round trip with synthetic data.

The browser establishes its existing learning identity before import. A shared browser lock serializes initial cookie creation when reports and learning chats open in multiple tabs. The receiving route requires the cookie before fetching the source. Tutor-image filtering applies while a reply streams and after reopening the chat.

Verification on 2026-11-18 passed 103 learning service tests, 49 interview web tests, 34 focused interview API and repository tests, and the website production build. Edge at desktop and phone widths passed the report-to-chat flow with a synthetic interview and synthetic model replies. The run covered opening the diagnostic, reading the source evidence, sending an answer, filtering external images and returning to the same saved chat. Source auth was tested with fixtures. The live API restart was blocked by automatic approval, so the round trip used isolated services and data.
