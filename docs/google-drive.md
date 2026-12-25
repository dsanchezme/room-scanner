# Optional Google Drive backup

Users can sign in with Google to save a capture (photos + measurements, the same `.zip` as **Export**) to their own Google Drive, then open it from a PC. It is optional: without signing in, everything works locally.

## Privacy and cost

- Scope: `https://www.googleapis.com/auth/drive.file` only. The app can see and change just the files it created, never the rest of the user's Drive. This scope is non-sensitive, so the OAuth app needs no Google verification.
- No backend: the browser talks to Google directly. The access token stays in memory for the session.
- Free: storage counts against the user's own Drive quota (15 GB free per Google account); the Drive API has no charge.

## How uploads work (`src/drive.ts`)

1. Find or create the `Room Scanner` folder.
2. Look for an earlier upload of the same room (`appProperties.roomId`) and update it in place; otherwise create a new file.
3. Resumable upload in 8 MiB chunks. On a network error, 5xx or 429 it backs off exponentially, asks Drive how many bytes it already has, and continues from there (up to 5 retries).

## Captures that reach the PC by themselves (`src/auto-transfer.ts`)

- **On the phone** (`views/auto-save.ts`): Settings → **Save captures to Drive when they end**, off by default and offered once Google is connected. When a capture screen closes with new photos, the capture joins a list of those still to save (kept in `localStorage`) and is uploaded like any other. It leaves the list only when the upload succeeds. If Google's permission ran out, the tap that ended the capture is used to ask again; if that does not work, the capture goes when the user taps **Sync**, or when the network is back. A failed upload is not repeated in a loop. It uses mobile data too, and the switch says so.
- **On the PC** (`views/multi-view-test.ts`): in the developer test of depth from several photos, **Connect and wait** takes the newest capture in Drive, opens and measures it, and then looks every 20 seconds for a newer one while the page stays open. If several arrive together, only the newest is taken. Captures that are not rooms walked with AR are said to be so and skipped.
- **Limits**: a browser cannot upload with the app closed, nor renew Google's permission (about an hour) without a click; the page says when it ran out. Captures are often taped after the photos, so the uploaded zip may lack those values: they can be typed on the PC, and the comparison updates without measuring again.

## Projects on every device (`src/sync.ts`)

Signing in with Google also works as the app's account: the same projects and spaces show up on every phone, tablet or PC where the user connects the same Google account. There is no server and no database service. The shared copy is one JSON file, `Room Scanner/projects.json`, in the user's own Drive (found by `appProperties.roomScanner = library`, not by name), so it stays free and the user can read or delete their data at any time.

- What travels: projects (name, dates) and spaces (name, floor, kind, tape measurements, when they were sent). Photos travel in each space's `.zip`, which the user saves to Drive as before; a space that arrived from another device offers **Get photos from Drive** to download them. Processed models travel as `.glb` next to the zip. A project's location never leaves the device it was recorded on.
- Merge rules (pure, unit-tested): every project and space carries `updatedAt`; the copy changed last wins, and exact ties are broken by content so every device picks the same one. Deletions are kept as tombstones (IndexedDB store `tombstones`, schema v4): a deletion wins over copies changed before it and loses to a change made after it, and a project stays alive while one of its spaces changed after the project was deleted. A record the user edits while a sync is running is kept and sent on the next round.
- When it runs (`views/sync-runner.ts`): right after signing in, 3 s after any local change, every 2 minutes while the app is visible, and when it comes back to the foreground. Google's access token lasts about an hour and is not kept across reloads, and getting a new one needs a tap (a popup). So after a reload the Projects screen shows a **Sync** card, and Settings shows the last sync and a **Sync now** button.
- Versioning: the file has `format` and `version`. An app that finds a newer version stops and asks the user to update instead of overwriting it.
- Limits: two devices writing in the same second can make one write go missing from the file until that device syncs again (it still has its records, and resends them). Furniture layouts in the viewer are not synced yet.

## One-time setup (project owner)

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project (free, no billing account needed).
2. Enable the **Google Drive API**.
3. Configure the **OAuth consent screen** (External) and add the `drive.file` scope.
4. Create an **OAuth client ID** of type _Web application_ with authorized JavaScript origins `https://room-scanner.pages.dev` and `http://localhost:5173`.
5. Put the client ID (a public value) in `.env.production` as `VITE_GOOGLE_CLIENT_ID=...` and push. When it is empty, the Google features are hidden.
6. For the PC engine's own sign-in (automatic processing with the app closed), create a second **OAuth client ID** of type _Desktop app_ in the same project. Put its ID in `.env.production` as `ENGINE_GOOGLE_CLIENT_ID=...`. Its secret is **never committed**: set `ENGINE_GOOGLE_CLIENT_SECRET` as a GitHub Actions repository secret (Settings → Secrets and variables → Actions), which the workflow that builds the engine's setup reads, and for a local build in `.env.production.local` (ignored by git). Both clients belong to one project, so they see the same `drive.file` files.

   Why a secret at all: Google's token endpoint still refuses a Desktop client's code exchange without `client_secret`, even with PKCE, and there is no free alternative without a server. The secret does end up inside the engine the setup installs, as with every installed app; Google's installed-app guidance accepts that, and the sign-in's real protections are PKCE, the one-time `state`, the loopback redirect, and the narrow `drive.file` scope. Keeping it out of git means a leak of the repository does not leak it, and it can be rotated (add a new secret in the client, update the GitHub secret, rebuild the setup, then disable the old one) without a commit.

7. **Publish the OAuth app to production** (Audience → Publish app). While it is in _Testing_, Google expires refresh tokens after 7 days, so the engine would need reconnecting every week. With only the non-sensitive `drive.file` scope, publishing needs no verification.

## The engine's sign-in (`engine/src/google-oauth.ts`)

The user clicks **Connect the engine to Google** on the app's PC screen. The engine returns Google's sign-in URL (with `state` and a PKCE challenge); the app opens it in a new tab; Google sends the browser back to `http://127.0.0.1:47613/api/v1/google/callback`, where the engine trades the code for a refresh token. The refresh token is stored in `%LOCALAPPDATA%\RoomScanner\data\google.json` (the user's own profile folder, readable only by that Windows user), like Google's own `gcloud` CLI keeps its sign-in. It never leaves the PC. It is not wrapped with DPAPI on purpose: a script that decrypts DPAPI data looks exactly like a password stealer to security software. From then on the engine gets access tokens by itself, checks Drive every 2 minutes (`engine/src/drive-sync.ts`) and uploads models, whether or not the app is open. **Disconnect** revokes the token at Google and deletes the file; if Google revokes it (the user removed access, or 7 days passed in Testing mode), the app shows a message to connect again.

## Current configuration

- Google Cloud project `room-scanner-517722` (owner's account), Google Drive API enabled.
- OAuth app "Room Scanner", audience External, publishing status **In production** (since 16 Dec 2026; no logo and only the non-sensitive `drive.file` scope, so no verification). Home page `https://room-scanner.pages.dev`, privacy policy `https://room-scanner.pages.dev/privacy.html` (`public/privacy.html`), authorized domain `room-scanner.pages.dev`.
- Web client "Room Scanner web" with the two origins above. The app uses the token model only, so its client secret is not used and must not be committed.
- Desktop client "Room Scanner engine" for the PC engine, ID in `.env.production` (`ENGINE_GOOGLE_CLIENT_ID`), secret as a GitHub Actions secret (`ENGINE_GOOGLE_CLIENT_SECRET`). The first secret was committed by mistake on 16 Dec 2026 and has been disabled.
