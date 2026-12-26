# Working on room-scanner

Standing rules from the project owner:

- Follow best practices: maintainable, clean, well-documented, robust code with proper tests.
- Write all code, comments, commit messages and documentation in **English**.
- The app UI is bilingual: every user-facing string goes in `src/i18n.ts`, in both Spanish (`es`) and English (`en`). Never hard-code UI text in views.
- Everything must stay free of charge, now and later: no paid services, no backend in the cloud, no vendor lock-in. The app is a static site; processing runs on the user's own devices (the phone itself or their PC).
- Security and privacy come first. Never commit keys, tokens or passwords (CI runs gitleaks; secrets live in GitHub Actions). Never use real personal data (addresses, coordinates, names of real places or people, emails) in tests, examples or docs: use made-up values or public landmarks. Nothing the app or the engine does may look like malware: no hidden windows, no script hosts (PowerShell, `.cmd`, `.vbs`), no execution-policy bypasses, no decrypting stored credentials from scripts, autostart only as a visible opt-in. See `docs/security.md`.
- Never mix Spanish and English in one text: each UI string, page or message is entirely in one language.
- Always show progress: every wait (Google, Drive, the engine, the database, the camera, a model) shows a spinner and a line saying what is happening, using the helpers in `ui.ts` (`withBusy`, `loadingLine`, `withBusyToast`); background work shows in the status bar (`activity.ts`).
- Never invent measurements. Values come from the user (tape) or from the reconstruction, and are labelled `MEASURED`, `ESTIMATED` or `PENDING`.

Before pushing, run `npm run check` (lint, format, tests, build). Keep decision logic in pure modules (`activity.ts`, `guidance.ts`, `spots.ts`, `quality.ts`, `export.ts`, `status.ts`, `router.ts`, `diagrams.ts`, `floor-plan.ts`, `wall-trace.ts`, `anchor-follow.ts`, `wall-finder.ts`, `plan-columns.ts`, `depth-probe.ts`, `photo-depth.ts`, `floor-line.ts`, `plan-export.ts`, `floor-join.ts`, `floor-walk.ts`, `room-objects.ts`, `object-kinds.ts`, `photo-kinds.ts`, `room-trace.ts`, `room-corners.ts`, `image-edges.ts`, `room-edges.ts`, `wall-coverage.ts`, `surface-color.ts`, `layout-list.ts`, `multi-view.ts`, `auto-transfer.ts`, `room-planes.ts`, `toScreen` in `overlay.ts`) with unit tests; DOM and device code (`main.ts`, `capture.ts`, `ui.ts`, `src/views/`) stays thin.
