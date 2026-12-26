# room-scanner

Installable web app (PWA) to scan rooms with a phone camera and turn them into 3D models, floor plans and movable blocks for large furniture, so remodeling ideas can be explored on real data.

Live app: https://room-scanner.pages.dev (deployed automatically from `main` by Cloudflare Pages). The installed app updates itself when opened online; Settings shows the version, the commit and the date of the build it runs. Settings → For developers holds an AR test that walks the user through checking the phone's tracking and depth step by step, and a wall test for phones without ARCore depth: the same wall measured one of two ways, chosen before starting (two points of its foot marked with the reticle, or from a photo), checked against a tape laid on the floor and against the same wall measured from several spots. Its steps ask for one thing at a time and say what to aim at (floor, tape or the foot of the tape's wall); it refuses a wall that is not the tape's, tape marks that do not agree and a floor the phone would be held more than 2 m above. A live edges test finds, in the camera picture, the edge under the reticle (floor, ceiling or corner between walls), builds the walls from the marked ones (each marked near both ends, nearly square walls made square, any number of them), computes the corners hidden by furniture and says how many marks are still missing and which wall needs another (with a skirting board's height, the edge along the floor is taken as its top; the ceiling's height is taken only right above a mark); the wall and edge tests keep their last result on the phone. On a PC, a depth test measures a room walked with AR from its exported `.zip`, in Chrome or Edge with nothing installed: a model (Depth Anything 3, downloaded once from Hugging Face) runs on the graphics card and the sizes are compared with the tape. With Google connected, the phone can save each capture to the user's Drive when it ends, and that test can wait for it and measure it by itself.

Everything is free: the app is a static site with no server, photos stay on the user's devices, and processing runs on the phone itself or on the user's own PC with open-source tools.

## How it works

1. **Guided capture (phone).** On Android phones with ARCore, first trace the room (mark the foot of each wall, then its doors and windows; it can be skipped), then walk round it with augmented reality: photos are taken automatically as you move, each with its exact position in meters, and a small plan of the traced room shows in red the walls still missing. Other phones capture like a photosphere: aim the reticle at each dot and the photo is taken automatically, from a few places in the room. See [docs/architecture.md](docs/architecture.md).
2. **Guided measurements.** Per space: length, width and ceiling height, door width and floor diagonal. With augmented reality the scale comes from the tracking and tape values are optional (they check it); a photosphere needs length, width and height. Anything not measured is exported as `PENDING`; measurements are never invented.
3. **Export.** A `.zip` with `photos/` and `manifest.json` (measurements, per-photo sensor data and, with augmented reality, each photo's camera pose and lens), shared to the PC.
4. **Processing on the phone or a PC.** On the phone, with no PC: objects, and rooms walked with augmented reality, which come out with walls, floor, ceiling, doors and windows; when the walk began with a trace, the walls and openings are the traced ones (see [first real test](docs/room-phone-field-test.md)). On a PC, a free engine installed once with a double-click (COLMAP + OpenMVS; NVIDIA GPU when present, CPU otherwise). It reconstructs the space, scales it with the tape measurements and finds large furniture as boxes. With the app open on the PC it processes new captures from Google Drive on its own and puts the model back in Drive for the phone. See [docs/pc-engine.md](docs/pc-engine.md).
5. **Floor plan traced with AR (phone only).** On an Android phone with ARCore, go round the room wall by wall: put the reticle where the floor meets each wall and mark two points of it, near its two ends; the corners are computed where each wall meets the next (even behind furniture, with any number of walls, L shapes included), a small plan shows the room as it comes in, and each step says what to aim at (tapping the corners one by one is still offered, "By corners"). Then the ceiling height (or, under a sloping roof, the height at each corner; a covered patio's translucent roof is marked as such, hatched on the plan and see-through in the model) each column (one tap for one in a corner, two against a wall, three standing on its own: filled on the plan like the walls and a box in the model), and two opposite corners of each door, window and arch (a doorless opening, with a straight or a round top): exact walls in any shape, and openings that curtains or pictures cannot fool. The app draws the plan with every wall's length, the area and the openings (an arch as a dashed line across its gap), and saves it as SVG or DXF (CAD). No photos, no tape, no PC; sizes are ESTIMATED. Corners are found from the walls as you look round, even behind furniture or round a column, and aiming near one takes it with a tap; otherwise a corner hidden behind furniture is taken from two aims at its edge, or, when its whole edge is hidden (a wardrobe up to the ceiling), from the feet of the two walls that meet there, doors and windows may reach a corner, each corner is anchored to the room so the outline follows ARCore's own corrections, and if the tracking loses its anchors the outline is realigned from two corners (an unclosed outline is kept to go on later). A room walked with AR gets it from the trace at the start of its walk. The rooms of a floor can be traced one after another in a single walk, or each on its own and then placed by a door or arch it shares with a room already on the floor (with the wall's thickness taped at the door frame, if you like); the floor's plan then draws them together, each named, with the floor's area and size, and the walls between rooms filled at their thickness (the gap between the two rooms' traces, or the value taped at a door), and the outer walls filled outwards at a thickness taped once per floor, as one SVG or DXF. See [docs/architecture.md](docs/architecture.md#floor-plan-traced-with-ar-floor-plants) and [a floor in one plan](docs/architecture.md#a-floor-in-one-plan-floor-joints).
6. **Viewer** on phone and PC: the 3D model (rooms made on the phone in solid colors, with tiled or planked floors drawn clean, and a color picker for every wall, floor, ceiling, door and window) or a clean grey view, a plan view cut at 1.2 m with walls, doors, windows and arches drawn, the list of walls and openings with their sizes (arches left open in the model, a round top cut along its curve), dimensions marked MEASURED / ESTIMATED / PENDING, and furniture boxes to move, turn, rename, add or remove, each named by its kind (bed, sofa, table, wardrobe, fridge…, recognized in the walk's photos or guessed from its size until the user says) and on a layer (furniture, appliances, other) that can be hidden to see the room empty. It also opens `.glb` files from other apps.

The UI is available in Spanish and English.

**Optional Google account:** sign in with Google to see the same projects and spaces on all your devices, and to save a capture to your own Drive (folder `Room Scanner`) and open it from a PC. The shared project list is a file in your own Drive, not a server. Only the app's own files are visible to it (`drive.file` scope). See [docs/google-drive.md](docs/google-drive.md).

## Development

Requires Node.js 22 (see `.node-version`).

```bash
npm install
npm run dev          # local dev server (the phone camera needs HTTPS: use the deployed preview)
npm test             # unit tests (Vitest)
npm run lint         # ESLint
npm run format       # Prettier
npm run check        # everything CI runs: lint, format check, tests, build
```

Project layout:

| Path                             | Purpose                                                        |
| -------------------------------- | -------------------------------------------------------------- |
| `src/main.ts`                    | App shell: fonts, service worker, route switch                 |
| `src/router.ts`                  | Pure hash routes (`#/`, `#/project/:id`, `#/space/:id`, …)     |
| `src/status.ts`                  | Pure space status: capture progress, steps, next step          |
| `src/ui.ts`                      | Shared UI parts: tab bar, top bar, chips, sheets, menus        |
| `src/views/`                     | One module per screen (projects, project, space, …)            |
| `src/diagrams.ts`                | Pure SVG drawings that show what each measure is               |
| `src/format.ts`                  | Pure number formatting (bytes)                                 |
| `src/kinds.ts`                   | Space kinds and how each one is captured                       |
| `src/capture.ts`                 | Capture screen: camera, sensors, auto shutter                  |
| `src/guidance.ts`                | Pure capture rules: when to shoot and what to tell the user    |
| `src/spots.ts`                   | Capture places and their sphere of target dots                 |
| `src/overlay.ts`                 | AR-style overlay: dots and reticle over the camera preview     |
| `src/quality.ts`                 | Sharpness, texture, glare and novelty metrics                  |
| `src/sensors.ts`                 | Compass, tilt, rotation speed and step detection               |
| `src/db.ts`                      | IndexedDB persistence (projects, spaces, measures, photos)     |
| `src/export.ts`                  | Archive format (`manifest.json` + photos)                      |
| `src/drive.ts`                   | Google Drive client: resumable, chunked upload with retry      |
| `src/sync.ts`                    | Merge rules that keep projects in step across devices          |
| `src/archive-import.ts`          | Reads photos back out of a capture .zip                        |
| `src/google-auth.ts`             | Optional Google sign-in (Identity Services, `drive.file`)      |
| `src/i18n.ts`                    | All UI strings in Spanish and English                          |
| `src/model-format.ts`            | Pure processed-model format shared by engine and viewer        |
| `src/glb.ts`                     | Pure GLB container reading and writing                         |
| `src/furniture.ts`               | Pure furniture-box rules (move, turn, keep inside the room)    |
| `src/objects.ts`                 | Pure: the object library (objects outside projects)            |
| `src/orbit.ts`                   | Pure guidance for scanning an object (walking around it)       |
| `src/selection.ts`               | Pure: choosing the object by tapping it, following it          |
| `src/outline.ts`                 | Pure: the outline and detector models' answers                 |
| `src/outline-worker.ts`          | Outline and detector models (MediaPipe) in a worker            |
| `src/png.ts`                     | Pure: object outlines as PNG files (app and engine)            |
| `src/hand.ts`                    | Pure guidance for scanning a small object in the hand          |
| `src/features.ts`                | Pure: corners in a photo, matched between photos               |
| `src/turntable.ts`               | Pure: how far an object turned in the hand between photos      |
| `src/hand-object.ts`             | Pure: a model of an object turned in the hand, on the phone    |
| `src/ar.ts`, `src/ar-session.ts` | AR tracking (WebXR): camera poses, hit tests                   |
| `src/walk.ts`                    | Pure guidance for walking a room with AR                       |
| `src/mat.ts`                     | Pure: camera poses from the scan mat's markers                 |
| `src/scale.ts`                   | Pure: model scale from tape values or tracking (app, engine)   |
| `src/phone-worker.ts`            | Worker that processes a capture on the phone                   |
| `src/phone-object.ts`            | Pure: an object's model on the phone (visual hull)             |
| `src/hull.ts`                    | Pure: visual hull, photos lined up with each other             |
| `src/surface.ts`                 | Pure: AR surface hits kept with each photo                     |
| `src/room-points.ts`             | Pure: points triangulated from a walk's known cameras          |
| `src/room-model.ts`              | Pure: a walked room's model on the phone (walls, openings)     |
| `src/room-objects.ts`            | Pure: a walked room's furniture as boxes, from tops and points |
| `src/object-kinds.ts`            | Pure: what a box is (user, photos or size) and its layer       |
| `src/photo-kinds.ts`             | Pure: box kinds voted from the object detector across photos   |
| `src/room-layout.ts`             | Pure: floor, ceiling and wall outline of a walked room         |
| `src/room-corners.ts`            | Pure: a walked room's corners from its photos (depth creases)  |
| `src/image-edges.ts`             | Pure: the straight edge nearest a point of a camera picture    |
| `src/room-edges.ts`              | Pure: a room from its edges aimed at live (walls, corners)     |
| `src/room-openings.ts`           | Pure: doors and windows found in a room's walls                |
| `src/room-trace.ts`              | Pure: a room traced at the start of its walk, for processing   |
| `src/room-texture.ts`            | Pure: wall, floor and ceiling pictures from the photos         |
| `src/surface-color.ts`           | Pure: solid colors and floor patterns of a walked room         |
| `src/layout-list.ts`             | Pure: walls and openings as the viewer lists and draws them    |
| `src/wall-coverage.ts`           | Pure: which walls, floor and ceiling a walk's photos have seen |
| `src/floor-plan.ts`              | Pure: a room's plan traced with AR (corners, height, openings) |
| `src/wall-trace.ts`              | Pure: a room traced wall by wall, two points at each foot      |
| `src/anchor-follow.ts`           | Pure: a traced outline kept on its AR anchors                  |
| `src/wall-finder.ts`             | Pure: walls and corners found from AR hits while tracing       |
| `src/depth-probe.ts`             | Pure: the AR test's numbers for ARCore's depth                 |
| `src/photo-depth.ts`             | Pure: depth from a photo, fitted to AR hit tests, in meters    |
| `src/floor-line.ts`              | Pure: a wall's foot from a photo or the reticle, tape check    |
| `src/depth-model.ts`             | Downloads and checks the depth model; runs it in a worker      |
| `src/depth-worker.ts`            | The depth model (Depth Anything V2 Small) in ONNX Runtime Web  |
| `src/auto-transfer.ts`           | Pure: captures that go from the phone to the PC through Drive  |
| `src/multi-view.ts`              | Pure: a walked room measured from several photos' depth        |
| `src/multi-view-model.ts`        | Downloads, checks and keeps Depth Anything 3 (PC test)         |
| `src/multi-view-worker.ts`       | Depth Anything 3 in ONNX Runtime Web on WebGPU                 |
| `src/room-planes.ts`             | Pure: walls, floor and ceiling in a cloud (app and PC engine)  |
| `src/plan-columns.ts`            | Pure: a column's footprint from one, two or three taps         |
| `src/plan-export.ts`             | Pure: a floor plan as SVG and DXF                              |
| `src/floor-join.ts`              | Pure: a floor's rooms in one plan, by walk or by shared doors  |
| `src/floor-walk.ts`              | Pure: a whole floor walked in one go (time, meters, route)     |
| `src/viewer3d.ts`                | three.js 3D view (lazy-loaded)                                 |
| `src/engine-client.ts`           | Client for the PC engine's local API                           |
| `src/pc-queue.ts`                | Pure: captures to process, state of processing runs            |
| `engine/`                        | PC engine (Node.js) and its Windows setup (Inno Setup)         |
| `tests/`, `engine/tests/`        | Unit tests                                                     |

## Roadmap

- [x] Installable PWA, guided capture, offline storage, measurements, `.zip` export
- [ ] Calibrate guidance thresholds with real captures from an ARCore phone
- [x] WebXR/ARCore pose to measure real movement between photos (objects, and rooms walked round; poses go to the engine)
- [x] Windows processing engine (COLMAP + OpenMVS, scaling from tape measurements)
- [x] Large-furniture detection (boxes)
- [x] 3D viewer with plan view and movable furniture; `.glb` download
- [ ] First run of the engine on a real Windows PC with a real capture
- [x] Processing on the phone, no PC needed: objects, and rooms walked with AR (walls, floor, ceiling, doors, windows)
- [x] Trace a room's corners and mark its doors and windows by tapping, as a floor plan of its own (SVG, DXF)
- [x] Walked rooms on the phone use the room traced at the start of the walk: its corners for the walls, its doors and windows
- [x] Tracing: corners found from the walls, corners behind furniture, doors and windows at a corner, a warning before turning too fast, corners anchored to the room, realigning after the anchors are lost
- [x] Coverage per wall while walking a traced room, on a small plan; the floor and the ceiling asked for with the phone tilted at them
- [x] Solid colors instead of photo textures, tiled and planked floors, a color picker in the viewer
- [x] Sloping ceilings: a height at each corner when tracing, trapezoid walls and a sloping ceiling in the model
- [x] Arches: doorless openings with a straight or a round top, marked when tracing, left open in the model, dashed in the plan
- [ ] More accurate walked rooms on the phone: the trace in the PC engine (see [first real test](docs/room-phone-field-test.md))
- [x] AR object scans survive tracking drift: photos lined up with each other before carving
- [ ] More robust AR object scans: a real capture replayed, outlines that agree, hollows, textures (see [docs/roadmap.md](docs/roadmap.md#making-ar-object-scans-robust-in-progress))
- [x] Layers that can be hidden (furniture, appliances, other) to see the room empty; each object's kind guessed from its size
- [x] Object kinds from the photos: sofas, beds, tables, chairs and fridges recognized when several photos agree
- [ ] Guiding the walk with the object detector, and decor as a layer of its own
- [x] Object scanner: walk around an object (e.g. a table in a store), get its scaled model cut out of its surroundings, and place it in a scanned space to check whether it fits
- [ ] Check the AR floor plan against the tape on a real phone
- [x] One plan per floor of the house: its rooms traced in one AR walk, drawn together (SVG, DXF)
- [x] Joining rooms traced on their own into their floor's plan, by the door or arch they share
- [x] Walls between rooms found with their thickness and drawn filled in the floor's plan
- [x] Outer walls with a thickness from the tape (one per floor)
- [ ] Sky masking outdoors, automatic scale for stairs

### Object scanner

The Objects tab scans a single object, for example a table seen in a store: the app guides three rounds around it (chest height, from above, from low down), and the phone or the PC engine builds its model cut out of what surrounds it. On Android phones with ARCore, augmented reality comes first: the phone measures where it is for every photo, so no tape value or printed mat is needed. Small objects, even plain ones, go on a printed scan mat, whose markers give each photo's position and the scale: the mat can turn on a plate in front of a still phone. Phones without AR use the mat for every object. A processed object can be placed in any processed space, at its real size, to check whether it fits before buying. See [docs/roadmap.md](docs/roadmap.md).

## Security and privacy

No server of ours, no tracking: captures stay on the device unless you save them to your own Google Drive, and the PC engine works only on your computer. See [docs/security.md](docs/security.md) and the [privacy policy](https://room-scanner.pages.dev/privacy.html). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Code signing policy

Free code signing for the Windows engine setup is provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org) (application in progress; until it is approved, releases are unsigned).

- Committers and reviewers: [dsanchezme](https://github.com/dsanchezme)
- Approvers: [dsanchezme](https://github.com/dsanchezme)

Only the setup built by GitHub Actions from this repository's `main` branch is signed, and each signing request is approved by hand. See [docs/code-signing.md](docs/code-signing.md).

**Privacy:** this program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. The setup downloads COLMAP and OpenMVS from their official GitHub releases while installing; the engine talks to Google Drive only after the user connects it. See the [privacy policy](https://room-scanner.pages.dev/privacy.html).

## License

Copyright (c) 2026 dsanchezme. Licensed under the [GNU General Public License v3.0](LICENSE): you may use, study, change and share this code, but any changed version you distribute must also be published under GPL-3.0 with its source. The engine downloads [COLMAP](https://github.com/colmap/colmap) and [OpenMVS](https://github.com/cdcseacave/openMVS) from their official releases; they keep their own licenses. The scan mat's marker detector is [js-aruco2](https://github.com/damianofalcioni/js-aruco2) (MIT), kept in `src/vendor/js-aruco2`. Processing on the phone bundles [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (MIT), the U²-Net small model (`public/models/u2netp.onnx`, Apache-2.0) and Depth Anything V2 Small (`public/models/depth-anything-v2-small-uint8.part*`, Apache-2.0); see [public/models/NOTICE.md](public/models/NOTICE.md).
