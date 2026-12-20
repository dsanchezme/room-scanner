# Architecture

## Goal

Capture a room with an ordinary phone (no LiDAR), reconstruct it in 3D on the user's PC, scale it with a few tape measurements, and extract floor plans and large furniture for remodeling proposals. Everything must be free and keep working without paid services.

## Components

```
Phone (PWA)                         PC
┌───────────────────────┐           ┌──────────────────────────────┐
│ Guided capture        │  .zip     │ Processing engine            │
│ Measurements          │ ───────▶  │  COLMAP / learned models     │
│ Local storage (IDB)   │           │  scale, floor plans, objects │
└───────────────────────┘           └──────────────┬───────────────┘
            ▲                                       │ results
            └──────────── Viewer (PWA, phone + PC) ◀┘
```

## Projects and spaces

Spaces (rooms) are grouped in **projects**, for example a whole house. Data lives in IndexedDB (`src/db.ts`, schema v4: `projects`, `rooms` indexed by `projectId`, `shots` indexed by `roomId`, `models`, and `tombstones` of deleted projects and spaces). With Google connected, projects and spaces are kept in step across the user's devices through one JSON file in their Drive (`src/sync.ts`, see [google-drive.md](google-drive.md#projects-on-every-device-srcsyncts)). Upgrading from v1 moves existing spaces into one unnamed project that the user can rename.

A project may store the place where it was created (browser Geolocation API, only with the user's permission; `src/geo.ts`). **New space here** reads the current position and `suggestProject` (`src/projects.ts`, pure) picks the closest project within 100 m plus the accuracy of both fixes; fixes worse than 500 m are ignored. If permission is denied or there is no fix, the location stays unset and everything works manually. Location never leaves the device: it is not in the export, the Drive backup or the synced project list.

## Object library

A scanned object (a table, a chair) belongs to no project and no space, so the user can scan it in a store and decide later where it goes. It is stored as a capture of kind `object` under the reserved project id `OBJECT_LIBRARY_ID` (`src/objects.ts`): capture, tape measurements, export, Drive (folder `Room Scanner/Objects/`), the PC engine, sync and the viewer handle it like any space, and the Objects tab lists them. Sync keeps these records although no project record exists for them. In the viewer, a processed object with known sizes can be placed in any processed space: it becomes a box of its own size (`boxFromObject` in `furniture.ts`, `ModelBox.objectId`) and the space's viewer draws the object's model inside it, so the user can drag it around and see whether it fits.

## Screens and navigation

The app has four tabs: Projects, Objects, Measure and Settings. Phones show them as a bottom bar; from 900 px wide they become a side rail. Every space follows the same four steps (capture, measure, process, view), and its screen always offers one main button for the next step. Creation happens in bottom sheets; rename, location and delete live in a "⋯" menu. Language and Google Drive are in Settings.

- `router.ts` parses and builds hash routes; `#/room/:id` stays as an alias of `#/space/:id`.
- `status.ts` derives a space's status and next step from its photos and measures, so every screen agrees.
- `src/views/` holds one thin module per screen; shared parts (tab bar, sheets, menus, chips) are in `ui.ts`.
- Drive archives go in `Room Scanner/<project name>/`, one zip per space. Folders and files are matched by `appProperties` (`projectId`, `roomId`), so renaming a project renames its folder, and a re-upload replaces the space's zip. Zips saved by older versions straight in `Room Scanner/` are moved into their project folders by `organizeCaptures` (before every upload, after connecting Google, and once from a button in Settings); zips of spaces this phone no longer has stay where they are.
- Drive uploads run in the background, not in the screen that started them. `uploads.ts` (pure) holds their state, so a status pill follows the user on every screen (`views/upload-status.ts`), the Process screen shows live progress when reopened, and a second upload of the same space is refused while one runs. While an upload runs the app keeps the screen awake (Screen Wake Lock), warns before closing, and holds back its own update reload (`registerType: 'prompt'`, applied by `main.ts` once uploads are idle). When it ends, `markDriveSaved` re-reads the space so edits made meanwhile are kept.
- Loading feedback: whenever the app waits for something, the user sees a spinner and a line saying what it is doing, also announced to screen readers. `ui.ts` has the building blocks: `withBusy` (a button shows a spinner and its action, e.g. "Connecting to Google…", while it works), `loadingLine` (a status line inside a card), `withBusyToast` (for menu actions with no button of their own) and `screenLoading` (`main.ts` covers a screen that takes more than 250 ms to draw). Work that outlives its screen (processing on this phone or PC, Drive uploads, a sync longer than a second) shows in the page-wide status bar; `activity.ts` (pure) decides what it lists and where it leads, leaving out what the current screen already shows.
- Measures are entered one at a time beside a drawing (`diagrams.ts`) and saved as the user types.
- Fonts (Inter, Space Grotesk) are bundled with the app, so it works offline and loads nothing from third parties.

## Kinds of space and capture patterns

Each space has a kind (`src/kinds.ts`): indoor room, open outdoor, stairs or facade; a scanned object is a capture of kind `object`. The kind picks the capture pattern (photosphere `sphere`, guided by `guidance.ts`; walking `path`, guided by `path.ts`; or `orbit` around an object, guided by `orbit.ts`), the tape measurements asked for, and processing hints written to the export manifest (v3: `room.kind` and `capture.{pattern, matcher, maskSky}`). In the path pattern a photo is taken after each detected step, or after a turn of 20° or more, when the phone is steady and the frame sharp; facade passes also keep the phone facing a fixed direction relative to the first photo. `spot` in the manifest is the place index (sphere), the pass index (path) or the ring index (orbit).

In the orbit pattern the user walks around the object in three rings: at chest height (camera pitch −30° ± 15°, 24 photo positions 15° apart), from above (−60°, 12 positions) and from low down (−5°, 12 positions). The camera always faces the object, so its compass heading says where around the object the user stands. A photo is taken when the heading reaches a pending position (within 7°) at the ring's height, steady and sharp; otherwise the screen asks to walk left or right, or to raise or lower the phone. A small map at the top right shows the positions done around the object, with the user at the bottom. A ring counts as done at 75 % of its positions.

### Choosing the object (orbit pattern)

Before the first photo the user taps the object to scan, so a cluttered scene cannot make the app or the engine pick the wrong thing (`selection.ts` and `outline.ts`, pure; `outline-worker.ts` and `selector.ts`, thin). Two small models run in a worker with MediaPipe Tasks for Web (`@mediapipe/tasks-vision`, pinned to 0.10.35 because later versions report usage statistics to Google), on the CPU in WebAssembly, from files the app serves itself (`public/models/`, Apache-2.0, see its `NOTICE.md`):

- **MagicTouch** (6.2 MB) is given the frame and a point and outlines the object at that point, edges included, in about 0.2 s. After a tap the region under the finger (or within 6 % of the frame diagonal of it) is the object. The outline is drawn over the preview; the user confirms it ("Scan this object"), taps another object, or skips choosing (the old behavior: whatever is in the middle).
- **EfficientDet-Lite0** (4.6 MB) marks common objects in the preview with dashed boxes before the tap (the surest 6; boxes covering more than 80 % of the frame are the scene, not an object), so the user sees what can be chosen. Only boxes are shown, no labels.

While capturing, each preview frame is outlined again as soon as the worker is free (a few times a second), pointed at the object's deepest point in the last outline (`innerPoint`, a distance transform: the middle of a chair's seat, not the gap between its legs), or at the middle of its last box if that misses. The result is the object again if it overlaps the last box (intersection over union at least 0.2). After 3 frames in a row without it, the object counts as lost and no photo is taken (`guide.objectLost`); while it is more than 55 % of the way from the middle to an edge, the screen asks to center it. Each photo keeps the object's place (`Shot.target`) and, computed in the background from the full-resolution photo, its outline (`Shot.mask`, a 256-pixel black-and-white PNG, `png.ts`). No frame leaves the device.

Until December 2026 the outline came from U²-Net small, a salient-object model that cannot be told which object is wanted; it was run on crops around the tap and took 1.5–5 s, often keeping only the most eye-catching part of the object. Processing on the phone still uses it for photos taken without choosing.

Processing uses the outlines: on the phone they replace running the model again on each photo; the PC engine aims at the object through each photo's `target` and drops any part of the mesh that falls outside the outline in most photos that see it (`engine/src/silhouette.ts`).

### Turning a small object in the hand (hand pattern)

A small object can be scanned without walking around it: when creating it the user picks "Turning it in your hand" (`Room.objectMode = 'hand'`, `HAND_PROFILE` in `kinds.ts`). The phone stays still, the user taps the object (choosing is required here) and turns it slowly in three turns: upright, on its side, upside down (20, 14 and 10 photos at least). The sensors cannot say how far the object turned, so `hand.ts` keeps a tiny greyscale picture of the object (24 × 24, blurred, normalized against light changes) and takes a photo when that picture has changed enough since the last photo (mean difference 0.25 [ESTIMATED], about 15° on a textured object) while it is not changing fast right now (blur). It waits while the phone itself turns (12°/s or more), while the object is lost or off-center.

On the PC (`capture.pattern: 'hand'`) the background stands still while the object turns, so COLMAP is given the outlines as masks (`--ImageReader.mask_path`, `<photo>.png` at full size) and places the photos from the object's own texture. The dense cloud is then cut to the points inside the outlines, the vertical is taken from the cameras of the first (upright) turn, and the object stands on its lowest point (`analyzeHandObject`). Limits: the fingers holding the object are often outlined with it and can leave fragments; plain, shiny or see-through objects give COLMAP too little texture.

The phone processes them too (`buildHandModel` in `hand-object.ts`), with the same visual hull as an orbit capture. Seen from the object, a still phone and a turning object are a camera walking round a still object; what the sensors gave there, how far round each photo was, comes here from the photos:

1. Corners are found inside each outline and matched between consecutive photos of a turn (`features.ts`: Harris corners, normalized patches, mutual best matches).
2. The turn between two photos is measured about the vertical (from the phone's pitch), with each detail taken to lie on the near side of a ball of the object's size (`spinAngle` and `predict` in `turntable.ts`). Free depths would let almost any turn explain a few matches (a shallow object turned a lot looks like a deep one turned a little), so this prior is what makes the angle measurable. A photo with no good link is assumed to follow the median step.
3. The angles are added up; when the last photos see the first ones again, the turn is scaled to 360° (`spinChain`).
4. Each turn becomes a ring of an orbit capture, and its outlines refine every angle, the distance and the field of view (`calibrate` in `hull.ts`). The sense of turning is not known, so both are tried and the one the outlines agree with better is kept. Later turns reuse the first turn's field of view.
5. The second and third turns are lined up with the first turn's shape: the 24 ways of holding a box are scored by how well the later outlines match the shape, and the best are refined by small tilts (`alignTurn`).

The outlines and photos are moved so the object sits in the middle (the hull's cameras aim there), then the shape, colors and scale are made as for an orbit capture. On a synthetic 12 × 8 × 10 cm box (three turns, 46 photos at 16–30° apart) it gives 12 × 9 × 10 cm, with all 46 photos placed, in about 16 s in desktop Chromium (a phone is slower). Turns of more than about 30° between photos lose the matches (corner patches change too much). Untested on real photos [ESTIMATED limits].

Two checks during the capture:

- **Plain objects are told early.** The phone can only follow the turn from details on the object, so the first 3 outlined photos are looked at (`texture.ts`): corners inside the outline that are corners in absolute terms (the smaller eigenvalue of the gradients round them at least 20; the corner finder alone keeps the strongest corners even on a plain surface, where they are noise or a face edge). If most photos show fewer than 25 [ESTIMATED], a sheet says the object is too plain for the hand and suggests the scan mat; the user can still go on. A synthetic plain block gets the warning after 3 photos.
- **The hand is taken out of the outline.** In the outline worker, MediaPipe Hand Landmarker (`public/models/hand_landmarker.task`, loaded only for this pattern) finds the hands; `hand-cut.ts` draws their bones and palm and takes that region out of the outline, keeps the biggest region and fills its holes, so a finger in front of the object does not carve a hole into it while fingers sticking out are cut off.

### On the scan mat (mat pattern)

The way to scan an object on phones without AR tracking (on phones with it, only for developers): "On the scan mat" (`Room.objectMode = 'mat'`, `MAT_PROFILE` in `kinds.ts`). The user prints a sheet (A4 or Letter, made on the device by `mat-pdf.ts`, no download) with a ring of 20 to 22 square markers (ArUco MIP 36h12, 28 mm, `mat.ts` has their places) round a free middle where the object stands, and a 10 cm bar to check the print scale. The ids differ between A4 and Letter, so the photos say which sheet was used.

Every photo that shows two or more markers says exactly where the camera was, whatever the object looks like, so plain and single-color objects (which the hand pattern cannot place) work, and the mat gives the scale: no tape value is required. The sheet may lie on a table while the user walks round it, or turn on a plate in front of a still phone.

- Capture: the orbit's three rings (35°, 60° and 20° looking down; lower than about 15° the markers flatten and cannot be read). A worker (`mat-worker.ts`, thin, with the vendored js-aruco2 detector in `mat-detect.ts`) looks for the markers in preview frames; `MatTracker` turns them into where the camera is round the mat (`viewAngles`) and `decideMat` (`orbit.ts`) guides as the orbit does, with the mat's heading and height instead of the compass's. Each photo is searched again at 1600 px in the background and its markers kept with it (`Shot.mat`). Tapping the object is required: without an outline the processing would take the sheet for the object.
- Placing the photos (`solveMat`, pure): a homography per photo, the focal length from the tilted ones (Zhang's constraints, their median, then a golden-section search on the reprojection error of a dozen photos), a pose per photo refined by Levenberg–Marquardt, and a marker that disagrees (a misread) dropped. Synthetic photos rendered with the real markers and read by the real detector: corners within a pixel, cameras within 1 mm, focal length within 0.1 %.
- On the phone (`buildMatModel`): nothing to calibrate; the hull is carved in meters round the point the outlines meet at, nothing below the sheet, with a strict hull (99.5 % of the photos, outlines grown a quarter voxel) since the cameras are exact. Synthetic 12 × 6 × 6 cm plain block, 32 photos: footprint 12.4 × 6.1 cm, height about 6.5 cm (the top, seen only from above, comes out a little high).
- Outlines that took the mat: the tap-to-outline tool often returns a plain object joined to the plain white sheet. `trimMat` (`mat-mask.ts`, pure) takes it back out: each outline pixel's ray meets the sheet's plane at a known point, and the pixel is dropped when that point is on the sheet and its color is the paper's (sampled from the sheet's blank border in the same photo) or, over a marker, the ink's. The biggest region is kept with its holes filled (a glint looks like paper). A white object on the white sheet would be erased whole, so then the outline is left as it was.
- Outlines that missed part of the object: with a strict hull one such outline would cut the object for every photo. A tolerant hull is carved first, and photos whose outline covers much less of it than the median (`outlineCovers` in `hull.ts`) are left out of the strict one.
- On the PC: the mat's texture helps COLMAP; the manifest gives each photo's camera from the mat (`shots[].camera`, v5: pose and the mat's shared focal length) and the engine uses it as for AR (known lens, known poses, alignment); older engines take meters per unit from the distances between camera centers (`shots[].mat.center`, `scaleFromCenters`, `matScale`).
- Scale: `scaleFromReference` labels it ESTIMATED with the source `scanMat`; tape values, if given, only check it (`scaleDisagrees` above 10 %, for example a sheet printed "fit to page").

### With AR tracking (ar pattern)

Where the browser offers it (Android Chrome with ARCore: WebXR `immersive-ar` with `camera-access`, `dom-overlay` and `hit-test`), "With augmented reality" (`Room.objectMode = 'ar'`, `AR_PROFILE` in `kinds.ts`) is the only way offered when creating an object (the scan mat, the compass orbit and turning it in the hand show only with developer options). The phone's AR tracking says where the camera is for every photo, in meters, whatever the object looks like: no mat, no compass. The object stands on a table and the user walks round it (it does not work for an object turned in the hand: AR follows the phone, not the object).

- Session (`ar-session.ts`, thin): the camera shows through a cleared WebGL layer and the capture controls are the DOM overlay. The camera picture is read on request inside the frame callback: the camera texture is drawn into a framebuffer of the size asked for (a 96 × 128 thumbnail for sharpness, the full picture, 864 × 1920 on a Galaxy A22, for a photo) and read back, with the pose of the same frame (`Shot.ar`: the view's `transform.matrix` and `projectionMatrix`). The texture follows the GL convention (first row at the bottom), so rows are flipped (`flipRows`).
- Choosing the object: the tap is outlined (MagicTouch); a hit test just below the outline's box finds the table in front of its base, and the ray through the outline gives a point at its front (`objectPoint`), pushed back by a third of its width and lowered half way (`middleGuess`): `Room.arTarget`. The outline is made again from the tap and points at the middle and half way down (`promptPoints`, `selectParts` in `selection.ts`), because the outline model often stops where a plain object's lit top meets its shaded side.
- Capture: the orbit's three rings (35°, 60° and 15° looking down); `anglesRound` gives where the camera is round the object and `decideAr` (`orbit.ts`) guides as the orbit does. Each photo is outlined in the background from the same prompt points; rays through the outlines' middles meet at the object's middle (`RayMeet`), which then replaces the guess for later photos and for processing.
- Small objects: each photo is outlined from a close square crop round where the object was in the last one (`cropAround`, `inCrop`; twice its box, at least 30 % of the short side), so the outline model sees it large, into a 1024 px mask of the whole photo; when the crop cut it (`cutByCrop`) the whole photo is outlined instead. The object's width from the tap (`widthAt`) gives how much of the picture it fills (`fillShare`); below a fifth of the width the guide asks to come closer while photos go on, above 80 % it asks to step back. Sizes under a meter are shown to the millimeter. The tap is looked for in a close crop round it first (35 % of the short side), so a small object far away is found. Each photo's outline must be where the object's middle shows and about its size (`plausibleOutline`; the outline model can take a square of a patterned table for a small object), otherwise it is dropped; below 12 % of the width nothing is shot until the user comes closer. In the simulation, a 4 × 3.5 × 1.3 cm box on a checkered table from 40 cm gave unusable outlines, and from 25 cm all 48 photos were outlined and it came out 4.1 × 3.5 × 2.4 cm. In Chromium with a simulated session, a 4 × 3.5 × 1.3 cm box at 20 cm came out 4.1 × 3.5 × 1.9 cm: a flat object comes out too tall, because the lowest round (about 15° looking down) cannot see under the top's far edge; a tape height, if given, is used as MEASURED.
- An AR session's space is not shared with the next one, so a capture is done in one go: opening it again offers to delete the earlier photos and start over.
- On the phone (`buildArModel`): the hull's cameras come straight from the poses (`arCamera`), the hull is carved in meters round where the outlines meet, nothing below the table, strict as on the mat. Synthetic 12 × 6 × 6 cm block, 32 rendered views (unit test): footprint within 11.6 to 12.8 × 5.6 to 6.6 cm, height 6 to 7 cm. In desktop Chromium with a simulated AR session walking round a box, the whole capture ran (48 photos, every one outlined) and processed to 12 × 6 × 6 cm.
- On the PC: the manifest gives each photo's full camera (`shots[].camera`, v5: pose and lens from the projection matrix, `arPhotoCamera`). The engine gives the lens to COLMAP, triangulates from the known poses instead of searching for them, and aligns the model to the camera centers, so it comes out in meters with Y up ([pc-engine.md](pc-engine.md#pipeline)).
- Scale: `scaleFromReference` labels it ESTIMATED with the source `arTracking`.

### A room walked with AR tracking (walk pattern)

On a phone with AR tracking (Android Chrome with ARCore), a new indoor room is scanned by walking round it (`Room.roomMode: 'ar'`, `WALK_PROFILE` in `kinds.ts`): the app chooses this on its own when the room is created and says so in one line; other phones keep the photosphere. Why: turning on the spot gives no depth, and the first pilot placed 4 of 12 photos; walking gives every photo a different place, and AR tracking gives each its pose in meters.

- Trace first (optional): the walk opens with the floor plan's tracing screen (`views/plan-trace.ts`, see [the floor plan](#floor-plan-traced-with-ar-floor-plants)): the floor, the corners, the ceiling height, the doors and the windows, then "Start walking". It can be skipped before the first corner. The trace is kept in the walk's own AR space (`Room.walkTrace`, `room-trace.ts`) for the processing, and as the space's floor plan (`Room.plan`, replacing an older one); a new walk drops it.
- Capture (`views/ar-walk.ts`, thin; rules in `walk.ts`, pure): a photo is taken each time the phone has moved 25 cm or turned 12° since the last one (`farEnough`), when it turns slower than 30°/s and the picture is sharp. Coverage counts the directions looked in, as 12 headings × 3 heights (floor, walls, ceiling): all round the walls and half of the floor and ceiling (`WalkCoverage`); the message says what is missing ("point a little towards the ceiling"). Five plain photos in a row (edge share under 3 %) show at once that the walls are too plain to work, while the user is still in the room. 60 photos with full coverage count as done.
- Each photo keeps its pose and lens (`Shot.ar`) and goes into manifest v5 as for an object: the engine triangulates from the known cameras, aligns the model to them and takes the scale from the tracking (`scaleFromReference`, source `arTracking`). Tape values are optional and only check it; a disagreement over 10 % shows `scaleDisagrees`.
- As with objects, one AR session's space is not shared with the next, so a walk is done in one go.

### Fewer choices

- Objects: on a phone with AR, AR is the only way offered; the scan mat, the compass orbit and turning it in the hand show only with developer options. Without AR the scan mat is the default, the compass orbit stays (the only way to scan furniture there), and turning it in the hand is for developers only (it fails on small or plain objects). When processing fails for an object captured another way, "Scan again another way" switches it to AR (or the mat), keeping its name and measurements.
- Settings → For developers (`dev.ts`, off by default) holds the AR tracking test.
- A test fails if a UI string is no longer used anywhere (`tests/i18n.test.ts`).

## Floor plan traced with AR (`floor-plan.ts`)

The goal is a plan of a whole house, floor by floor, with walls, doors and windows. Its base is a plan per room drawn on the phone with AR tracking (Android Chrome with ARCore: WebXR `immersive-ar` with `hit-test` and `dom-overlay`), with no photos, no tape and no PC. A room or open outdoor space offers it on its screen (a card under the four steps); a plan synced from another device shows on any device, while drawing needs AR. A room walked with AR is traced the same way at the start of its walk, so its plan comes with the walk.

Tracing (`views/plan-trace.ts`, thin, over an AR session its caller keeps: alone in `views/plan-draw.ts`, or at the start of `views/ar-walk.ts`; every rule in `floor-plan.ts`, pure and unit tested):

1. **Floor.** The user points at the floor; hit tests under the aim circle are tried every 250 ms, and the first surface between 0.9 and 2.2 m below the phone (`floorHeight`) is the floor, so a table or a bed is not taken for it.
2. **Corners.** The user puts the aim circle on each corner where the floor meets the walls, going round the room, and taps "Add corner". No further hit test is needed: the ray through the circle meets the floor's plane at the corner (`aimOnFloor`), which works on plain walls and floors where ARCore finds no surface. The aim must point at least 8° down and meet the floor within 6 m, where a small tilt does not move the point much. The wall being drawn shows over the camera with its live length; a corner within 15 cm of the last one is ignored, and aiming within 30 cm of the first one (with three or more) closes the outline (`cornerAction`); "Close the plan" closes it from anywhere.
3. **Ceiling height** (rooms only; it may be skipped). The user aims at the top edge of a wall: the ray meets that wall's vertical plane (`aimOnWalls`, the nearest wall along the ray, up to 30 cm past its ends), and the point's height above the floor is the ceiling's. Heights outside 1.5–6 m are refused as a wrong aim.
4. **Doors and windows** (optional). The user picks door or window and aims at two opposite corners of it on the same wall (`openingAction`, `openingFrom`): each gives a place along the wall and a height. A door's bottom is the floor; a window keeps its sill height. Openings narrower or lower than 20 cm are two taps on one spot and are refused.

Undo steps back one corner, the height or one opening. The plan is saved (`Room.plan`) once the outline is closed; leaving before that keeps the plan the space had. `toPlan` moves the corners to the plan's own frame (first corner at the origin, first wall along +x, millimeters), since an AR session's space means nothing in the next one. `Room.plan` is synced with the space (`sync.ts` keeps rooms whole) and read back with `parsePlan`, which drops a damaged plan or opening rather than break a screen.

The plan screen (`views/plan.ts`, route `#/space/<id>/plan`) shows the drawing, the length and width (extent along and across the longest wall), height, area, perimeter, each wall with its doors and windows, and each opening's size. Everything is `ESTIMATED`; where the user taped a length, width or height, that `MEASURED` value is shown instead, with the plan's beside it. Walls that cross (corners tapped out of order, `selfCrossing`) show a warning.

Export (`plan-export.ts`, pure): **SVG** (centimeters, walls with gaps where the openings are, door swings, windows, each wall's length; the downloaded file adds the space's name, area and date) and **DXF** (AutoCAD R12 text format, meters, y up, layers `WALLS`, `DOORS`, `WINDOWS`, `DIMENSIONS`), which LibreCAD, FreeCAD and other CAD programs open.

Checked in desktop Chromium with a simulated AR session (a fake `navigator.xr` with a scripted pose and a floor at a known height): an L-shaped 5 × 4 m room with a 2 × 2 m notch came out with walls of 500, 200, 200, 200, 300 and 400 cm, 16 m², a 250 cm ceiling, a 90 × 205 cm door and a 120 × 120 cm window. Through the walk, a 4 × 3 m room traced clockwise was saved as the walk's trace and plan, and the processing's layout put the door and the window on the right walls at the right places; skipping the trace drops the previous walk's one at once. Accuracy on a real phone is not measured yet [ESTIMATED: ARCore's tracking typically drifts a few centimeters over a room; to be checked against the tape].

Why it exists next to the walk's automatic walls and openings (`room-layout.ts`, `room-openings.ts`): on the first real room those came from the edge of the floor hits rather than the walls (`wallsNotFound`), and a picture was taken for a window behind curtains ([first real test](room-phone-field-test.md)). Tapped corners and openings do not depend on what the photos show.

Limits: walls are lines (no thickness yet); each room is its own plan, not yet joined with the others of its floor; a corner hidden behind furniture has to be aimed at where it would be. A plan drawn on its own is in its own AR session, so only a trace taken at the start of a walk feeds the walk's processing (next section).

## Processing location: user's choice

Processing can run on the phone (slower, lighter result, no computer needed) or on a PC (faster, dense mesh). See [roadmap](roadmap.md#where-processing-runs-the-user-decides). On the phone this works for scanned objects and for rooms walked with AR tracking: for objects, a module worker (`phone-worker.ts`) cuts the object out of each photo with a small segmentation model and builds its visual hull (`segment.ts`, `hull.ts`, `mesh.ts`, `phone-object.ts`, all pure and unit tested, including an end-to-end test on a rendered table); `views/phone-runner.ts` starts it and saves the model like one from a PC, and `phone-run.ts` tracks its progress for every screen. The runtime's WebAssembly and the model (`public/models/`) are cached on first use, not precached with the app. Details: [roadmap](roadmap.md#processing-an-object-on-the-phone). Rooms: see the next section.

### Processing a walked room on the phone

A room walked with AR tracking (walk pattern) is processed on the phone into walls, a floor, a ceiling, doors, windows and the tops of large furniture, all textured from the photos. Photospheres and path captures still need the PC: without AR poses the phone cannot place their photos. The worker runs `buildRoomModel` (`room-model.ts`, pure) on photos scaled down to 480 px (corners) and 512 px (colors), never scaled up:

1. **AR surface hits.** During the walk the AR session casts a 5 × 7 grid of hit tests from the camera (`surface.ts`, `ar-session.ts`) and keeps up to 300 hits per photo, with the frames between photos sampled too: points on the floor, the walls and table tops, each with its surface normal and the camera it was seen from.
2. **Points from photos** (`room-points.ts`): corners in each photo are matched along their epipolar line in the next 6 photos (the poses are known, so the search is a segment between 0.3 and 12 m), checked by correlation both ways, triangulated with at least 2° of parallax and at most 2 px of reprojection error.
3. **Walls** (`room-layout.ts`): the floor is the lowest strong level of up-facing hits, the ceiling the highest level of down-facing hits or points above the cameras (a taped height wins). The walls' direction is the angle that makes the points line up best; candidate wall lines are histogram peaks along both axes, and the room is the set of cells of those lines that the camera rays crossed freely, grown from the cameras and stopped by well-supported walls. The outline is traced round it, so L-shaped rooms work. Where the walls have too little evidence (plain walls that AR does not detect), the outline falls back to the edge of the floor hits and the viewer warns `wallsNotFound`.

   **With a trace** (`room-trace.ts`, `tracedRoom`): when the walk began with a trace, none of that guessing is needed. The trace was taken in the same AR session as the photos, so its corners are already in their space: the outline goes through the tapped corners, turned so the longest wall and then the longer side run along X, centered and counter-clockwise, as `findLayout` gives it. The floor is the one found while tracing; the height is the tape's, else the traced one, else the ceiling found in the points. A trace whose walls cross or that encloses under 1.5 m² is ignored, and the walls are found in the points as before.

4. **Textures** (`room-texture.ts`): each wall, the floor and the ceiling get an orthophoto (2 and 2.5 cm per pixel), each texel the median of the 3 photos that see it best, skipping photos whose view is blocked by another wall.
5. **Doors and windows** (`room-openings.ts`): for each wall, a 5 cm grid of evidence from the camera rays: rays that stop on the wall (solid), that go through it (an open door, glass), and points in front of it (furniture). Rectangles of door and window size are scored by the contrast along their four sides in the wall's texture and by how much passes through; a door reaches the floor, a window has wall under it. Each opening has a confidence; below 0.6 the viewer marks it to check (`openingsUnsure`). When the user went through the doors and windows while tracing, the marked ones are used instead (confidence 1, positions turned to the outline's direction) and none are looked for, so no warning: zero marked openings means the room has none. If they left that step unfinished, the openings are found in the photos.
6. **Model** (`room-mesh.ts`, `glb-textured.ts`): walls with their openings cut out, floor and ceiling polygons, faces seen from inside, one PNG texture per part in the GLB. `ModelResult` lists `walls` and `openings` (`model-format.ts`), with sizes `ESTIMATED` from the AR scale, or `MEASURED` where taped. The viewer lists them (`layout-list.ts`) and draws them in plan view.

Synthetic test (`tests/room-model.test.ts`, a 4.2 × 3.4 × 2.5 m room rendered from a 120-photo walk): dimensions within 5 cm, the door and the window found with their sizes, a picture on a wall not taken for a window, the table found; the same with a trace of the room's corners, door and window, and with a trace that cannot be a room (ignored); in desktop Chromium the whole run takes about 6 s [ESTIMATED for a phone: several times longer]. Not yet tested on a real capture.

## PC processing engine: GPU optional

A Node.js program in `engine/`, installed once with a standard Windows setup (`engine/installer/`, built by CI) and run in its own visible window. It uses an NVIDIA GPU (CUDA builds of COLMAP and OpenMVS) when one is present and the CPU otherwise; the result is the same, only slower. The app talks to it over a local API on `127.0.0.1`, so the browser on the PC does the Google Drive work and the engine never needs an account. Details: [pc-engine.md](pc-engine.md).

Pure, unit-tested parts: `analysis.ts` (vertical, scale, furniture boxes), `walls.ts` (wall direction, walls, floor and ceiling as planes), `pipeline.ts` (command lines, progress, how photos are placed), `known-model.ts` (known cameras for COLMAP), `benchmark.ts` (accuracy scores), `manifest.ts` and `archive.ts` (untrusted input), `http-policy.ts` (who may call the API), `jobs.ts` (queue), `inbox.ts`, `config.ts`, `gpu.ts`, `colmap.ts`, `ply.ts`. Thin: `process.ts`, `runner.ts`, `server.ts`, `store.ts`, `main.ts`.

## Processed models and the viewer

The engine writes one GLB per space: the textured mesh under a root node that places it in room coordinates (meters, Y up, floor at 0), and the `ModelResult` (`src/model-format.ts`) in the glTF root `extras`. The app keeps models in IndexedDB (schema v3, store `models`, keyed by space id, with the user's furniture layout) and in Drive next to the capture (`appProperties.captureModifiedTime` says which upload it came from, so a new upload is processed again). The viewer (`views/viewer.ts`, `viewer3d.ts`) loads three.js only when a model is shown.

## Capture guidance (photosphere style)

Capture should feel like taking a panorama. At each **place** the screen shows a sphere of white target dots around the user (3 rows: 6 dots at +45°, 10 on the horizon, 6 at −45°, defined in `src/spots.ts`). The user turns and tilts the phone to put the central reticle on a dot; the app shoots automatically and the dot turns green.

A sphere from a single place has no parallax, so it cannot recover depth (the main failure of the first pilot). After a place is done the app asks the user to walk 1–2 m to another area and tap **Next place**; 4 places per room are recommended (e.g. near each corner). The parallax between places is what the reconstruction needs.

The camera direction comes from `cameraDirection()` (`src/sensors.ts`), which applies the full W3C rotation `Rz(alpha)·Rx(beta)·Ry(gamma)` to the camera axis, so it stays correct with the phone upright.

Every 150 ms `decide()` (`src/guidance.ts`) applies these rules in order:

1. No orientation sensors → manual shutter only.
2. Place complete → move to the next place (or finish after the recommended count).
3. Reticle more than 7° from the nearest pending dot → arrow towards it.
4. Rotating at 15°/s or faster → hold still.
5. Frame below the absolute sharpness floor → wait.
6. Otherwise shoot (at most every 400 ms). Glare or blank surfaces only add a hint; they never block a photo.

## Export format (`manifest.json`, version 5)

A capture is written with the lowest version that holds what it has, so an engine installed before a version keeps processing captures that do not need it. The engine reads v2 to v5.

- `room`: id, name, floor, kind (v3)
- `capture`: pattern, matcher, maskSky (v3)
- `measures[]`: `key`, `required`, `valueCm`, `status` (`MEASURED` | `PENDING`)
- `shots[]`: `file`, `takenAt`, `width`, `height`, `headingDeg`, `pitchDeg`, `spot` (capture place), `sharpness`, `stepsSinceLast`, `auto`, and from v4 `target` (`x`, `y`, `box: [x, y, w, h]`, shares of the photo, or null) and `mask` (`masks/<n>.png`, white = the chosen object, or null); scan mat captures (pattern `mat`) also `mat` (`center: [x, y, z]`, the camera in meters from the middle of the mat, or null); AR captures (pattern `ar`) also `ar` (`center: [x, y, z]`, the camera in meters in the AR session's space, or null); from v5, AR and scan mat captures also `camera` (`source`: `ar` or `mat`; `rotation`: the camera-from-world rotation, row-major 3 × 3, camera axes x right, y down, z forward as in COLMAP and OpenCV; `center`: meters, Y up; `fx`, `fy`, `cx`, `cy`: pinhole lens in pixels of the photo; or null when neither placed the photo; `src/photo-camera.ts`), and any photo `source` (`photo`: the camera's photo mode, `video`: a frame of the live video, `ar`: the AR camera image)

### Keeping photos alike (`camera-lock.ts`)

At the first photo of a visit the app locks white balance, and for objects also focus at its current distance, where the browser allows it (`applyConstraints`): refocusing changes the focal length a little, which the reconstruction would otherwise guess photo by photo. A room keeps focusing, since it is seen from 30 cm to 5 m. Exposure stays automatic: locked, a window turns the rest of a room dark. If the camera's photo mode (`takePhoto`) fails once, the rest of the scan uses video frames, so all photos keep one size.

## Pilot findings (2026-12-14)

12 photos of a small office: classic structure-from-motion registered only 4. Causes: few photos, turning on the spot, blank walls and frosted glass (1,100–1,800 features per photo vs. 6,000+ with furniture), slow shutter (1/24–1/60 s). The first capture UI (automatic shots based on image novelty) felt unintuitive in testing and took too few photos; it was replaced by the photosphere-style flow above.
