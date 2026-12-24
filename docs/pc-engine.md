# PC processing engine

The engine turns a capture (`.zip` with `manifest.json` and photos) into a scaled, textured 3D model of the space with its large furniture as boxes. It runs on the user's own Windows PC, uses free, open-source tools only, and needs no account or cloud service.

## Install (once)

1. In the app on the PC: **Settings → Process captures on this PC → Download the installer**. It downloads `RoomScannerEngineSetup.exe` from the latest GitHub release (`engine-v<version>`, with `SHA256SUMS.txt`). [`/engine.html`](../public/engine.html) explains what it installs, for users and their IT teams.
2. Run it. It is a standard Inno Setup wizard (`engine/installer/room-scanner-engine.iss`), per user, with no administrator rights and no scripts. It:
   - installs `engine.mjs` and Node.js 22's `node.exe` (signed by the OpenJS Foundation) in `%LOCALAPPDATA%\Programs\RoomScanner`;
   - downloads COLMAP 4.1.1 and OpenMVS 2.4.0 from their official GitHub releases into `tools\`, each pinned at build time to an exact URL, size and SHA-256; a mismatch stops the setup;
   - offers **Use my NVIDIA graphics card** when `nvidia-smi` is present (CUDA builds of COLMAP and OpenMVS) and writes `config.json` with `device` `auto` or `cpu`;
   - adds **Room Scanner engine** (in Spanish, **Motor de Room Scanner**) to the Start menu, and to Startup (minimized) only if the user ticks that option, which is off by default;
   - passes the wizard's language to the engine (`--lang=en|es`), so the folders in `Documents\Room Scanner` are `Inbox`/`Models` in English and `Entrada`/`Modelos` in Spanish, and the engine window speaks the same language;
   - registers an uninstaller in **Settings → Apps**, and removes the files of the old script installer (before 0.3.0), keeping its data.
3. Start **Room Scanner engine** (the setup offers to). It runs in its own console window, which shows a short status in the setup's language (`engine/src/messages.ts`; technical messages go to `engine.log` in English); closing it stops the engine.
4. In the app, press **Connect to the engine**. Chrome asks once whether the site may use programs on this computer (Local Network Access); allow it.

Run a newer setup to update. Uninstalling removes the engine and its data folder (`%LOCALAPPDATA%\RoomScanner`, including the Google sign-in) and keeps `Documents\Room Scanner`.

### Why a setup and not a script

Version 0.2.0 and earlier used `install.cmd` + PowerShell (`-ExecutionPolicy Bypass`), a hidden `wscript` launcher and a Startup shortcut. Endpoint protection classified that as malware: every one of those is a pattern malware uses. The setup avoids them all: no script hosts, nothing hidden, autostart opt-in and visible, every download pinned. It is not code-signed yet, so Windows SmartScreen shows "Unknown publisher" and new files have no reputation; signing needs a certificate (free for open-source projects through SignPath Foundation).

## How captures get to it (no manual steps)

| Path                     | What the user does                                                                                                  | What happens                                                                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Drive, automatic**     | On the phone: save the capture to Drive. On the PC: leave the app open with **Process automatically** on            | Every 2 minutes the app lists the captures in Drive, sends any without an up-to-date model to the engine, and uploads the model (`.glb`) next to the capture. The phone downloads it from **View 3D model**. |
| **Drive, one at a time** | On the PC: **Process** next to a capture                                                                            | Same, for that capture.                                                                                                                                                                                      |
| **Same device**          | Captured on this PC (or a tablet with the engine): **Process → Process now**                                        | The app sends the capture straight to the engine.                                                                                                                                                            |
| **Folder**               | Copy the `.zip` into `Documents\Room Scanner\Inbox` (`Entrada` in Spanish; or point Google Drive for desktop there) | The engine picks it up once its size stops changing and writes `Documents\Room Scanner\Models\<name>.glb` (`Modelos` in Spanish), which **Open a .glb file** shows in the app.                               |

**Automatic mode, engine**: when the engine is built with a Google OAuth client (see `docs/google-drive.md`), the PC screen offers **Connect the engine to Google**. After that one sign-in, the engine itself checks Drive every 2 minutes, processes new captures and uploads the models, whenever the PC is on, with the app closed. Otherwise the app's own automatic mode is used: it only runs while the app is open and holds a valid Google token, because browsers block sign-in popups that the user did not click, so after about an hour without a click it waits until the user presses **Refresh**.

**Engine page**: the engine also serves its own page at `http://127.0.0.1:47613/` (`engine/src/page.ts`), in its language: version, tools, the engine's Google connection with **Connect the engine to Google**, and the latest jobs. It needs no browser permission, because it is not a public website reaching this computer. It is the way in when Chrome's "Apps on device" permission (Local Network Access) is blocked, for example by a company policy: connect the engine to Google there, and it processes Drive captures by itself.

## Pipeline

`engine/src/pipeline.ts` builds the command lines; `process.ts` runs them one job at a time (`jobs.ts`), at below-normal priority so the PC stays usable.

1. **COLMAP** `feature_extractor` (SIFT, GPU when present; one shared camera when all photos have the same size), `exhaustive_matcher` (or `sequential_matcher` for stairs, facades and captures over 400 photos), `mapper`, `image_undistorter`, `model_converter` (text model for the analysis).
   - **Known cameras** (manifest v5, AR and scan mat captures; `placementOf` in `pipeline.ts`): the phone already knows each photo's pose and lens, so COLMAP is told rather than left to guess. The lens goes to `feature_extractor` (`PINHOLE` with the known focal lengths and principal point). With a known camera for at least 80 % of the photos and one shared lens, `mapper` is replaced by `point_triangulator` (points triangulated from the known poses; `known-model.ts` writes them as a text model under the ids COLMAP gave the photos, read from its database with Node's built-in SQLite, `colmap-db.ts`) and `bundle_adjuster` (poses and points refined together, lens fixed: held poses keep the phone's noise, and on the synthetic room walk the dense cloud then lost its walls, 1.8 px against 0.24 px). Every posed photo is then placed, even a plain object's with few matches. With fewer known cameras, `mapper` runs as before from the known lens. In both cases `model_aligner` then moves, turns and scales the model onto the known camera centers (robust: cameras more than 5 % of the camera spread off, 2–50 cm, are outvoted), so the model is in meters with Y up. That step is optional: if it fails, the model is used as it is and scaled as before.
   - An object turned in the hand also gives its outlines to the dense step (`DensifyPointCloud --mask-path`, `.mask.png` per photo, black = ignore), so the still background does not smear round it.
2. **OpenMVS** `InterfaceCOLMAP`, `DensifyPointCloud` (with looser view pairing, `DENSIFY_CONFIG`: photos taken from one place share no baseline, and the default pairing left a third of them unused), `ReconstructMesh` (decimated by half), `TextureMesh` (GLB, textures up to 4096 px, seam leveling off because it painted texture patches black). The texture atlases OpenMVS writes next to the GLB are packed into it (`embedResources` in `src/glb.ts`). With a GPU the CUDA build runs first; if it fails to start, the CPU build runs the same step. No device flag is passed: the CPU build has no GPU options.
3. **Analysis** (`analysis.ts`, pure and unit-tested with synthetic rooms):
   - _Up direction_: people hold the phone upright, so each photo's "right" axis is level. Up is the direction most perpendicular to all of them, signed by the photos' own "up". If all photos face one way (a facade), their average "up" is used.
   - _Walls_ (rooms, `src/room-planes.ts`): the turn around the vertical that makes histograms of the points (between knee and head height) along the two axes most peaked, since each wall then falls into one or two bins; points seen through doors and windows are too few and too spread out to move it. Each wall is then the outermost strong peak on its side, placed at the median of the points round it, and the floor and ceiling likewise from the points in the middle of the room. Sizes are measured between these planes, and how tightly their points hug them is logged (`planeFit`). A side with no clear plane falls back to the 2–98 % spread of the points, with the `wallsNotFound` warning. Other kinds of space keep the smallest robust (2–98 %) bounding rectangle. X becomes the long side.
   - _Scale_: each tape value is paired with the matching length of the reconstruction (length and width by size, plus ceiling height and the optional diagonal for rooms; the facade width for facades). The scale is their median; their spread is reported and a warning shown above 10 %. Without tape values the scale is `PENDING` and no metric sizes are shown. Stairs have no automatic rule yet.
   - _Dimensions_: taped values stay `MEASURED`; the rest are `ESTIMATED` from the scaled model, or `PENDING`.
   - _Furniture_: points from 10 cm up to 90 % of the ceiling height, away from the walls, binned on a 5 cm floor grid; connected areas become boxes (`ESTIMATED`) if at least 0.08 m² and 30 cm high. Furniture against a wall is often seen only from the front (a wardrobe's doors), so a box is stretched to a wall when the gap is under 10 cm, or under 1 m with no floor seen in it (the object hides that floor).
   - _Scanned objects_ (`kind: 'object'`, `object-analysis.ts`, pure and unit-tested with a synthetic table, chair and room):
     - _Where the object is_: the point closest to every photo's line of sight (least squares), since the user keeps the object in the middle of the screen. The median horizontal distance of the cameras to it is the walk radius, which sets every other threshold, so nothing depends on the reconstruction's arbitrary scale.
     - _What it stands on_: the lowest strong layer of points below that point, looked for in the ring around the object (50–90 % of the walk radius), where the floor shows all around while the object's own top does not.
     - _The object_: points above that surface, within 90 % of the walk radius, binned on a floor grid (2 % of the radius); the connected area that reaches nearest the aim point is the object. Small gaps are not closed, so a chair a hand's width from a table stays apart. If no area is found, the model is kept whole, upright, with only the tape sizes and the `objectNotFound` warning.
     - _Axes, scale, sizes_: the smallest bounding rectangle of the object's footprint sets X (its longest side) and Z; height runs from the surface to the 99th percentile. Tape values for length, width and height scale it as for rooms.
     - _Cut-out_: triangles of the textured mesh outside the object's box (plus a small margin, from just above the surface) are removed with `cropTriangles` (`src/glb.ts`), which also drops the vertices and data nothing uses, so the file only carries the object.
4. **Result**: the OpenMVS GLB with one new root node holding the transform (meters, Y up, floor at 0, centered) and the `ModelResult` (`src/model-format.ts`) in the glTF root `extras.roomScanner`. One file carries the model and everything known about it. For an object the frame is the object's own: standing on y = 0, centered on its footprint, its longest side along X.

## Local API

The engine listens on `http://127.0.0.1:47613` only. Requests must come from the app's origins (`room-scanner.pages.dev` and local dev servers; not previews) or from the engine's own page and name a loopback `Host` (blocks DNS rebinding); requests without an `Origin` may only read. See `engine/src/server.ts` for the endpoints.

## Files on the PC

| Path                                         | Content                                                                                                              |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `%LOCALAPPDATA%\Programs\RoomScanner`        | `engine.mjs` (the whole engine, one file), `node\node.exe`, `tools\` (COLMAP, OpenMVS) and `config.json`             |
| `%LOCALAPPDATA%\RoomScanner\data\jobs`       | One folder per job: `job.json`, `engine.log`, `model.glb`. Photos and work files are deleted after a successful job. |
| `%LOCALAPPDATA%\RoomScanner\data\engine.log` | Engine messages (kept under 5 MB)                                                                                    |

## Development

`npm run build` builds the app and then the engine (`engine/vite.config.ts`), which bundles `engine/src/main.ts` into `engine/installer/build/engine.mjs` (not published on the site). `npm run engine:setup` also runs `engine/installer/prepare.ts`, which fetches `node.exe` (checked against nodejs.org's SHA256SUMS) and pins the tool downloads into `build/downloads.iss`; `iscc engine\installer\room-scanner-engine.iss` then builds the setup on Windows. GitHub Actions does all of it (`.github/workflows/engine-setup.yml`) and, on `main`, publishes a release per version. The engine finds the tools in its `tools\` folder (`findTools` in `engine/src/config.ts`); a `config.json` next to it can override any path. To run it elsewhere: `node engine.mjs` with a `config.json` that points to COLMAP and OpenMVS. Set `"keepWork": true` in `config.json` to keep each job's photos and sparse/dense models in its job folder for troubleshooting (they are deleted by default).

Tested end to end on Linux with COLMAP 4.1.1 (conda-forge, CPU) and OpenMVS 2.4.0 (Ubuntu release) on a synthetic textured 4 × 3 × 2.5 m room rendered like a real capture (88 photos from 4 places, about 12 minutes on 4 CPU cores):

- 83 to 88 of 88 photos placed; camera positions within 1 cm of the truth once scaled; scale within 0.1 % of the truth, tape values agreeing within 2–6 %.
- The wardrobe against a wall is found with the right footprint (about 20 cm too wide where it stood 20 cm from a side wall, and 10–15 cm short).
- **Known gap**: the floor, the ceiling and a low box in the middle of the room are mostly missing from the dense model, because they are only seen by the tilted photo rows from places far apart. Real photos (sharper, more detail) may do better; if not, the capture needs extra floor-level photos. The first real capture will tell.
- COLMAP is not deterministic: one run placed a few photos wrongly and produced a model whose tape values disagreed by 80 % (the app then shows the `scaleDisagrees` warning).

The setup is built and compiled by CI on Windows but has not been run on a real PC yet; the first install on the target laptop is the remaining check.

### Accuracy benchmark

`npm run bench -- --dataset <folder> [--colmap <path>] [--openmvs <dir>] [--out scores.json] [--max-error 0.03] [--min-placed 0.75]` runs the engine on every capture of a folder and prints, for each, the share of photos placed, the mean reprojection error of the sparse model and each dimension against the tape (`engine/src/benchmark.ts`, pure; `bench.ts` runs it). Each `<name>.zip` capture needs a `<name>.truth.json` next to it with the tape-measured sizes: `{ "lengthCm": 412, "widthCm": 305, "heightCm": 251 }` (any may be left out). With `--max-error` or `--min-placed` it exits with an error when a capture breaks the limit, for use in CI. Captures of real rooms and objects stay on the user's own disk: they are personal data and never go in the repository.

A change to capture or processing counts as an improvement only if it beats the numbers before it on the same dataset. First results on synthetic AR captures (COLMAP 4.1.1 and OpenMVS 2.4.0, CPU), a 30 × 20 × 15 cm box on a table photographed from 36 places with 5 mm and 0.3° of noise added to the AR poses, are in the table below [ESTIMATED: synthetic, not yet a real capture].

| Capture      | Engine path                                          | Photos placed | Reprojection (px) | Length (30 cm) | Width (20 cm) | Height (15 cm) |
| ------------ | ---------------------------------------------------- | ------------- | ----------------- | -------------- | ------------- | -------------- |
| Textured box | known cameras (v5)                                   | 36 / 36       | 0.51              | 30.0           | 20.0          | 15.0           |
| Textured box | before (v4: COLMAP alone, scale from camera centers) | 36 / 36       | 0.34              | 61.0           | 54.0          | 33.0           |
| Plain box    | known cameras (v5)                                   | 36 / 36       | 0.53              | 25.0           | 1.0           | 16.0           |
| Plain box    | before (v4)                                          | 36 / 36       | 0.55              | none           | none          | none           |

With known cameras the textured box comes out exact, where the old path cut it out of its surroundings wrongly. A plain box is now placed and roughly sized, but its plain faces give the dense step almost no points, so its sizes are still wrong: for plain objects the phone's outline-based shape (or the scan mat with tape) remains the better route.
A synthetic 4.0 × 3.2 × 2.5 m room walked with AR (pattern `walk`: 72 photos from an oval path, looking outward, with 1 cm and 0.5° of noise on the poses, no tape) [ESTIMATED: synthetic]:

| Engine                                                     | Photos placed | Reprojection (px) | Length (400 cm) | Width (320 cm) | Height (250 cm) |
| ---------------------------------------------------------- | ------------- | ----------------- | --------------- | -------------- | --------------- |
| known cameras, AR scale, wall planes (5 of 6 found)        | 72 / 72       | 0.24              | 392 (−2.0 %)    | 328 (+2.5 %)   | 237 (−5.2 %)    |
| same, before OpenMVS stopped cropping spaces to its guess  | 72 / 72       | 0.19              | 353 (−11.8 %)   | 297 (−7.2 %)   | 253 (+1.2 %)    |
| same, with the cameras held at the phone's poses (dropped) | 72 / 72       | 1.80              | 432 (+8.0 %)    | 256 (−20.0 %)  | 214 (−14.4 %)   |

OpenMVS guesses a region of interest from where the cameras look, which fits cameras round an object but cut the walls, floor and ceiling off a room, whose cameras look outward; for spaces the engine now turns that guess off (`--estimate-roi 0 --crop-to-roi 0`). The room is also measured without any tape: its scale comes from the AR poses.
