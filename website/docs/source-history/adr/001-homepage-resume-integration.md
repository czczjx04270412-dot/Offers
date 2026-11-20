# Homepage and resume workflow share one frontend

2026-11-06

## Context

The approved homepage was a standalone static HTML preview on 8765. The existing resume application already implements parsing, eight templates, editing, version-aware optimization review and exports on 5186, with an existing same-origin local AI proxy to 5190.

## Decision

Use the existing React/Vite application as the owner of both `/` and `/resume/*`. Port homepage styles as a scoped CSS module and the animated globe as a React component that cleans up observers, animation frames and events on navigation. Reuse the existing resume routes and API contracts. Keep the working local origin and private backend configuration unchanged.

Rename product-facing labels/assets/metadata to KNOWVIA. Do not rename persistence databases, stored keys or workspace packages as part of a visual rebrand. These hold existing local documents or dependency contracts.

The previous static entry redirects to the integrated app so old bookmarks still work. Retire that redirect when the static preview server/bookmark is no longer needed; the React homepage remains the only implementation owner.

## Consequences

Navigation keeps the existing Redux session and original-document storage. No duplicate resume pipeline, separate data migration, new dependency, production authorization shortcut or new model endpoint is introduced. The local unauthed gateway still requires a separate production integration before public deployment.
