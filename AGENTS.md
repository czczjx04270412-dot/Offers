# KNOWVIA AI resume branch

- This branch contains only the resume application and required shared dependencies. Keep the official website and other product implementations out.
- Use Node.js 24+. Run commands at the repository root: `npm run build`, `npm run test:server`, `npm run test:e2e`.
- Frontend routes start at `/resume`; local web port 5186, API port 5190, test web port 5197.
- Preserve original uploaded documents; keep edited/optimized content session-only. Do not commit actual user resumes or environment secrets.
- Use the synthetic fixtures under `frontend/tests/fixtures` for verification. Never call paid models in automated tests.
- Shared scene code is a transitive dependency, not a separate enabled product. Production auth/quota/database integration remains outside this local development branch.
