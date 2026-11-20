# KNOWVIA local website

- Frontend root: `zhitu/`, React + TypeScript + Vite. Preserve the existing resume editor and its eight templates.
- `/` is the KNOWVIA word-stream/globe homepage; `/resume` is the upload entry. The homepage resume link must enter the real workflow.
- Run `npm --prefix zhitu run build` and `npm --prefix zhitu run test:e2e` for routing or resume workflow changes. Browser tests use synthetic documents and intercepted AI responses on port 5197.
- Port 5186 is the local website; same-origin `/api/resume/*` proxies to the existing loopback gateway at 5190. Do not expose this local gateway as a public authenticated service.
- User-facing branding is KNOWVIA. Keep existing IndexedDB/localStorage keys and backend workspace identifiers compatible with existing local documents.
- Do not print or commit environment secrets or real resumes. Treat pre-existing uncommitted changes as user-owned.
- Integration status and rollback: `docs/project-control/STATE.md`.
