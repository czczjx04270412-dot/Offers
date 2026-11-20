# KNOWVIA integration state

- Updated: 2026-11-06
- Mode: continuation of the existing resume frontend, with homepage migration.
- Status: verified locally.
- Branch/base: `codex/resume-local-preview`, `6b14602eead665ba1c7f35e6884c3b21a65927be`; substantial pre-existing user changes were present.

## Behavior

`/` renders the approved white word-stream and rotating word globe. The AI resume link enters `/resume`, then the existing import → template → editor → optimization → review → apply/export flow. The sidebar Logo returns to `/` in the same React app. Other homepage feature buttons and login remain explicit placeholders.

Visible branding, metadata, favicon and launcher identity use KNOWVIA. Historical original-document databases/cache keys and backend packages retain compatible internal identifiers. Backend source and environment files were not changed.

## Verification

- Before changes: `npm run build` passed; `npm run test:e2e -- --reporter=line`: 20/20 passed.
- After changes: the same build passed; browser suite: 23/23 passed, including desktop/mobile homepage navigation, globe drag/keyboard/reduced motion and all 20 resume regressions.
- Running frontend `http://127.0.0.1:5186/` and backend `http://127.0.0.1:5190/api/resume/health` return 200. Same-origin frontend health reports `ready`.
- POST `{}` through `/api/resume/optimize` with the correct frontend Origin returns 422 `INVALID_INPUT`, confirming proxy/origin/input handling without triggering a model call.
- Remaining scope: AI regression responses were intercepted. No new paid model request, production Web auth/task-token integration, deployment or data migration was performed. Existing chunk-size warnings remain.

## Rollback

Task-start copies of touched existing files are in `.local-preview/knowvia-migration-20261106/before/`, with paths relative to this repository. Restore only those files; remove the task-added `Home` files and `tests/home.spec.ts` if rolling back this integration. Preserve other uncommitted work. Do not reset the repository or rename browser storage.

The old static preview on port 8765 redirects to 5186. Its original HTML is retained beside it as `knowvia-static-before-integration.html` and `word-globe-static-before-integration.html` in the Codex visualization directory.

## Next step

Continue resume feature development inside the same app; use the existing backend contract for a separately scoped production authentication/deployment phase.

## Homepage completion — 2026-11-06

Completed the sections below the approved first screen while preserving its visuals, links and behavior. Added presentation-only tool tabs, résumé preview and steps, empty body-copy slots, resource/FAQ/about sections and a static footer. Build passed; E2E passed 23/23; three desktop/mobile first-screen screenshot pairs are pixel/hash identical. Run npm from canonical `D:/Xiaochengzi/website/resume/zhitu`, not the `D:/官网优化` junction. Sources, scope, verification artifacts and task-only rollback: [homepage completion record](../design-references/home-completion-20261106.md).
