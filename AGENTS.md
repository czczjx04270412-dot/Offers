# KNOWVIA website branch

- Frontend source: `frontend/`. Preserve the approved white word-stream/globe homepage and the existing resume flow.
- Root commands: `npm run setup`, `npm run dev`, `npm run build`, `npm run test:e2e`.
- `/` is the homepage, `/resume` is the upload entry. Homepage links and blank introduction copy must retain their existing behavior unless explicitly requested otherwise.
- Web port 5186; local resume API proxy 5190; browser tests 5197.
- Use synthetic fixtures in `frontend/tests/fixtures`. Do not commit secrets, actual uploaded resumes or generated artifacts.
- Preserve existing browser storage keys. This branch contains frontend code; the local AI service is maintained on `codex/ai-resume-optimization`.
