# Security and privacy

Room Scanner has to be safe to install on a managed work computer: it must not expose personal data or keys, and nothing it does may look like malware. This page lists how each part meets that, so a change can be checked against it.

## Personal data

- Photos, measurements and the project's location stay on the device (IndexedDB). The location is never exported, synced or uploaded.
- With Google sign-in, the app and the engine use only the `drive.file` scope: they see the files Room Scanner created, nothing else in the user's Drive.
- There is no server of ours. The site is static (Cloudflare Pages); processing runs on the user's own devices (the phone or their PC).
- The repository holds no real personal data: tests and examples use made-up values and public landmarks.

## Keys

- Committed: only public identifiers (the two Google OAuth client IDs).
- The engine's Google client secret is a GitHub Actions secret, injected when the setup is built. Google requires it for a desktop sign-in even with PKCE, so it ends up inside the installed engine, as with any desktop app; the sign-in's protections are PKCE, a one-time `state`, the loopback redirect and the narrow scope.
- The engine's Google refresh token is stored in the user's own profile folder (`%LOCALAPPDATA%\RoomScanner\data\google.json`), like Google's `gcloud` CLI does. It is not wrapped with DPAPI from a script, because that is what password stealers do.
- CI runs gitleaks on every pull request and push to `main` (`.github/workflows/secrets.yml`).

## The web app

- `public/_headers` sets a strict Content Security Policy: scripts only from the app itself and Google's sign-in library; network only to the app, Google's Drive API and sign-in, the engine on `127.0.0.1:47613`, and Hugging Face (`huggingface.co`, `*.hf.co`) for one developer test's model; no framing. Camera, location and motion sensors are allowed for the app itself only; microphone, payments and USB are off.
- The depth test with several photos (Settings → For developers) downloads its model from Hugging Face only when the user runs it. The address names an exact revision and the file's size and SHA-256 are checked before use. Hugging Face sees the computer's IP address, as any website does, and the screen says so; no photo or measurement is sent.
- Photos go to the user's Drive by themselves only if they turn that on in Settings (off by default), with the same `drive.file` scope as a manual save.
- No inline scripts in any page.
- Processing an object on the phone runs WebAssembly (ONNX Runtime Web) and a segmentation model, both served by the app itself from its own origin; the policy allows `'wasm-unsafe-eval'` so the browser may compile that WebAssembly, which does not allow JavaScript `eval`. The photos never leave the device.

## The PC engine

- A standard Inno Setup installer, per user, no administrator rights, no services or drivers, no scripts; an entry in Settings › Apps with an uninstaller. See `docs/pc-engine.md`.
- It runs in its own visible console window, titled in the user's language. Starting at sign-in is an opt-in, minimized, visible shortcut in the Startup folder.
- Its downloads (COLMAP, OpenMVS) are pinned at build time to exact URLs, sizes and SHA-256 sums; Node.js is bundled and signed by the OpenJS Foundation.
- Its HTTP API listens on `127.0.0.1` only, accepts only the production app's origin, its own page at `http://127.0.0.1:47613/` (strict CSP, no inline script, no framing) and local development servers, and checks the `Host` header against DNS rebinding. Preview deployments are not trusted.
- Its child processes (COLMAP, OpenMVS, `nvidia-smi`) share the engine's console: no hidden windows.
- Each release on GitHub lists the setup's SHA-256 and every pinned download.

## Still open

- The setup is not code-signed, so Windows shows "Unknown publisher" and new releases have no reputation. The repository is now public under the GPL-3.0 license, so it can apply for free signing from the SignPath Foundation.

## Reporting a problem

See [SECURITY.md](../SECURITY.md) to report a vulnerability privately.
