# Roadmap

The app becomes a general scanner with two modes. **Space** is the current focus.

## 0. House floor plans (goal)

The goal: a reasonably accurate plan of a house scanned with the phone, floor by floor, with walls, doors, windows and arches.

1. **Plan of a room drawn with AR (done, first version).** Corners tapped on the floor, the ceiling height, doors and windows marked on their walls; SVG and DXF export. Phone only, no PC, all `ESTIMATED`. See [architecture](architecture.md#floor-plan-traced-with-ar-floor-plants).
2. **Check it on a real phone (next).** Draw a few rooms with a Galaxy A22 and compare each wall, the height and the openings with a tape; write the errors down here before promising any figure in the UI.
3. **A floor of the house in one plan (in progress).** Rooms of the same floor (`Room.floor`) joined into one plan. Two ways, in this order:
   - _One walk per floor (done, first version)_: the AR session is kept while walking from room to room, so every room's corners are already in one space; the floor's plan screen draws them together, with their names, area and extent, and saves SVG and DXF. A session lost halfway (the phone locked) stops the walk: the rooms traced so far keep their places, the rest need a new walk. See [architecture](architecture.md#a-floor-in-one-plan-floor-joints). Still to do: try it with a simulated AR session and on a real phone.
   - _Joining by shared doors (done, first version)_: each room drawn on its own, then placed by the door or arch it shares with a room already on the floor; the user picks the two doorways, sees the room where it would go and confirms. A wall thickness taped at the door frame keeps the two rooms apart by it (`MEASURED`). A floor may start from any room traced on its own, and mix walked and placed rooms. Works with plans drawn on different days. Still to do: nudging a room by hand (dragging or turning it a little) when a doorway was marked a few centimeters off; proposing the doorway pair on its own (same width, facing walls).
4. **Wall thickness (in progress).** Done: a thickness taped at a shared door sets the gap between the two rooms placed by it; walls between two rooms are found from the gap between their faces (3–60 cm), listed with their thickness (`ESTIMATED`, or `MEASURED` when taped) and drawn filled in the floor's plan, SVG and DXF, with doors, arches and windows left open. Outer walls (done, first version): one thickness taped per floor at a window or the front door, drawn filled outwards on every stretch of wall that faces no other room, with mitred corners and joined across the walls between rooms. Still to do: a thickness per outer wall where they differ (an old facade and a newer extension); the model built with thick inner and outer walls.
5. **Traced plan in the walked room's model (done, first version).** The phone's processing of a room walked with AR (`room-layout.ts`, `room-openings.ts`) found walls from the edge of the floor hits when it saw no wall (`wallsNotFound`) and took pictures for windows ([first real test](room-phone-field-test.md)). Now the walk starts by tracing the room in the same AR session (it can be skipped), and the processing takes the walls from the tapped corners and uses the marked doors and windows instead of looking for them (`room-trace.ts`); the space gets its floor plan from the same trace. See [architecture](architecture.md#processing-a-walked-room-on-the-phone). Still to do:
   - _Check it on a real phone_, with step 2.
   - _The PC engine_ does not read the trace yet: the export (manifest v5) leaves `Room.walkTrace` out, so a walk processed on a PC still finds its own walls. Adding it means a manifest field and the engine aligning its model to the walk's AR space, which it already does for the cameras.
   - _Openings marked but not finished_: when the user leaves the doors and windows step early, all openings are found in the photos; the marked ones could be kept and only the others looked for.

### Space scanning: feedback from the first trace

What a first try of tracing and walking a few rooms on a phone turned up, and what is done about each point.

1. **A corner behind furniture (done).** It could only be aimed at where it would be. Now it is taken from two sights of its vertical edge, above the furniture, from two places; the corner is where they cross seen from above. See [architecture](architecture.md#floor-plan-traced-with-ar-floor-plants).
2. **Turning fast loses the outline (done).** The screen asks to turn more slowly before ARCore loses the room; after a loss or a jump the outline is realigned from the last two corners aimed at again; leaving or losing the AR session keeps the unclosed outline in memory, and the next trace of the space goes on from it after the same realignment. A later real test still lost the outline often, so corners are now anchored (point 10).
3. **Doors and windows at a corner (done).** The second aim landing on the next wall was refused; now an aim within 40 cm of the shared corner is taken at the corner, on the opening's wall.
4. **Sloping ceilings (done).** A room under the roof is higher on one side; a trace had one height, so its highest point was used. Done as planned, see [architecture](architecture.md#floor-plan-traced-with-ar-floor-plants):
   - _Trace_: after the first height (still one tap, for flat ceilings), a "Sloping ceiling" choice asks for the top of each corner's vertical edge; the height is where the aim comes closest to the vertical line through that corner (the same ray-to-line step as the hidden corner). `SessionTrace` and `FloorPlan` get `cornerHeightsM` next to `heightM` (old plans keep working), `parsePlan` and `parseTrace` check it.
   - _Plan and export_: the plan screen lists the lowest and highest height; the DXF and SVG stay plans seen from above.
   - _Model_: walls become trapezoids (`ModelWall` gets a height at each end), the ceiling a polygon at each corner's height (a plane when the corners fit one, else split into triangles), and an opening's top is checked against the wall's height where it is.
   - _Walk processing_: with a traced sloping ceiling, its corners are used as is; without, `findLayout` keeps one level.
   - _Still open_: a ridge or a dormer away from the corners (the ceiling is straight between corners); finding a slope in the photos without a trace; trying it in a real attic room.
5. **Colors instead of photo textures (done).** The orthophotos of walls, floor and ceiling mix the photos' light and blur, and look worse than a solid color. Done as planned, see [architecture](architecture.md#processing-a-walked-room-on-the-phone):
   - _Solid colors_: each wall, the floor, the ceiling and each door and window gets one color, the robust median of what the photos see of it (away from its edges and from what stands in front), white-balanced against the ceiling; no textures in the GLB, which also makes it much smaller. A color picker on the model lets the user correct any surface's color by hand.
   - _Floors with a pattern_: tiles and planks are found from the floor's orthophoto (a strong period in its autocorrelation along two axes for tiles, along one for planks, with the grout or joint color as the darker level). The floor then gets a clean repeating texture drawn from that: tile size and grout, or plank width and length with offset joints, in the measured colors.
   - The PC engine keeps its photo textures: its dense mesh gives sharp ones.
   - _Still open_: test the pattern finder on real floors (lit unevenly, with rugs and furniture over part of it), and let the user change the tile or plank size by hand as they change colors.
6. **Seeing the model grow while walking (coverage per wall done; preview planned).** In the first try the progress bar never filled, after very many photos, and the user could not tell what was missing. Why: the bar counts which directions the phone pointed in (12 headings × floor, walls and ceiling), not which parts of the room were seen; it asks for half of all headings while looking more than 25° up, which nobody does while walking, and it cannot say _where_ to go. What can be done, with the trace taken first:
   - _Coverage per surface (done)_: see [architecture](architecture.md#a-room-walked-with-ar-tracking-walk-pattern). As planned: the walls, floor and ceiling are known from the trace before the first photo. Each photo's view (its pose and the AR surface hits it already has) marks which 25 cm cells of each wall, of the floor and of the ceiling it saw, and at what angle. A small plan in the corner shows each wall colored by how much of it is seen (by at least 3 photos at under 60°), and the arrow points to the least-seen wall. The walk ends when every wall is covered, instead of on a direction count. This replaces `WalkCoverage` when a trace exists; without one, the current guide stays.
   - _Floor and ceiling asked for (done)_: in a real walk the floor and ceiling were never asked for, because a level photo's glancing view of them counted. They now count only when faced within 55°, so the guide asks to tilt down at the floor and up at the ceiling once the walls are done, and their colors and the floor's pattern come from photos that really show them.
   - _A live preview of the model (feasible now that point 5 is done)_: with solid colors, a surface's color is a running median that each photo updates in a few milliseconds, so the room's box (walls from the trace, doors and windows as marked) can be shown in its colors as it fills in, on the same small plan or as a 3D thumbnail.
   - _The full processing in real time (not planned)_: matching corners between photos, finding furniture tops and doors in the photos takes seconds per photo on a phone and would slow the camera; with the trace and colors there is little left for it to add while walking, so it stays after the walk.

7. **Arches (done).** An archway between two rooms had to be marked as a door, and its curved top came out as a rectangle up to its highest point. Now an arch is an opening of its own, see [architecture](architecture.md#floor-plan-traced-with-ar-floor-plants):
   - _Trace_: a third button next to door and window, and a "Round / Flat" choice for its top. A round arch takes the same two aims as a door (its foot, then the far side where the curve starts); its rise is a semicircle's, half its width, `ESTIMATED`, lowered to a segmental arch where the ceiling is lower. Chosen over a third aim at the crown to keep arches as quick as doors; that aim stays possible (the plan already stores `riseM`) if real segmental arches come out wrong.
   - _Plan and export_: a gap in the wall with a dashed line across it, in SVG and in a DXF layer `ARCHES` with a `DASHED` line type; counted and listed on the plan screen.
   - _Model_: a hole with no panel and no color, a round top cut along its curve (the wall cut at each point of the curve, so every piece stays convex); listed in the viewer and drawn dashed in its plan view.
   - _Still open_: arches found in the photos (an open door and an archway leave the same evidence, so it is not tried); pointed or elliptical tops; round-topped windows and doors.
8. **A corner hidden along its whole edge (done).** A wardrobe up to the ceiling, or a cupboard in the corner, hides the vertical edge too, so the two sights cannot be taken; in a real room traced behind a sofa the two opposite walls came out 32 cm apart in length. Now a third way, "From the walls", takes the corner from the two walls that meet there: points aimed at each wall's foot where it shows, away from the furniture, give each wall's line on the floor, and the corner is where they meet. The wall leading to the corner uses the corner before it as one point, so it is three aims (four for the first corner). See [architecture](architecture.md#floor-plan-traced-with-ar-floor-plants). _Still open_: the wall's top edge (where it meets the ceiling) instead of its foot, when furniture runs along the whole wall: its height is not known while tracing corners.
9. **Objects in a walked room (done).** In a real test a sofa came out as two boxes on top of each other, boxes were not turned to the walls, tall furniture with no top to hit was missed, and boxes could not be hidden. Now, see [architecture](architecture.md#processing-a-walked-room-on-the-phone) (step 8) and [the viewer](architecture.md#processed-models-and-the-viewer):
   - _Detection_: the triangulated points are used as well as the AR hits on tops, so a wardrobe or a fridge is found from its front and run back to the wall behind it; overlapping pieces of one object are merged; boxes are turned to the walls and sized from the evidence, without stray points.
   - _Kinds and layers_: each box gets a kind guessed from its size (bed, sofa, table, coffee table, chair, wardrobe, cabinet, counter, fridge, other), which the user can change, and sits on a layer (furniture, appliances, other) that can be hidden in the viewer.
   - _Kinds from the photos (done, first version)_: the object detector the app already ships names sofas, beds, tables, chairs and fridges in the walk's photos; each box is drawn into each photo and takes a kind only when at least 3 photos agree, else the size guess stays. Not yet tried on a real walk: the thresholds are from synthetic tests.
   - _Still open_: guiding the walk with the detector (run on the live camera, it could ask to go round a piece of furniture seen from one side only, or point out one no box was made for); wardrobes, cabinets and counters, which the detector does not know; decor and small objects as a layer of their own; boxes that follow an L-shaped sofa or a corner counter instead of one box round it.
10. **The outline slips off the room (done, first version).** In a real test the outline kept drifting off the room, realigning had to be done again and again, and doors and windows could not be placed. The cause: corners were kept as fixed coordinates while ARCore corrects its map (after a short loss, or closing a loop), which shifts the whole session space; and any loss over a second or camera jump over 30 cm asked for realigning. Now each corner is an AR anchor that ARCore moves with its corrections, and realigning is asked for only when the anchors themselves are lost. See [architecture](architecture.md#floor-plan-traced-with-ar-floor-plants). _Still open_: try it on a real phone; anchors for the walk after the trace (its photos and the trace are in one space already, but a correction during the walk still shifts the later photos against the trace).
11. **Columns (done, first version).** In a real test the room had columns in its corners, so its outline was not the room's shape. A column is now an element of its own: the outline goes round the walls behind it, and a "Columns" step marks each column with one tap (in a corner), two (against a wall) or three (on its own). The plan fills it like the walls (SVG, and DXF on a `COLUMNS` layer) and leaves it out of the area, and the model stands it as a box to the ceiling in its wall's color. See [architecture](architecture.md#floor-plan-traced-with-ar-floor-plants). _Still open_: round columns; telling a column found from the walls from a wardrobe, to offer it as a column on its own; beams across the ceiling.
12. **Corners found on their own (done, first version).** Aiming at every corner by hand is slow and hard behind furniture. Now a grid of rays is hit-tested on the walls while corners are traced, each wall's line on the floor is fitted from its hits (RANSAC), and each corner where two walls meet, hidden or not, and each column's step is offered: aiming near one takes it with one tap; aiming by hand stays for what was not found. See [architecture](architecture.md#floor-plan-traced-with-ar-floor-plants). ARCore's own wall planes are not used: Chrome offers plane detection only behind a flag. _Still open_: try it on real rooms (plain walls give ARCore few points); curved walls; telling a wardrobe from a column (both are a box in a corner, so both corners are offered).
13. **A covered patio under a translucent roof (done, first version).** The test space was a patio under polycarbonate panels on a metal frame, sloping from one wall to the opposite one. Its slope could already be traced corner by corner; now a "Translucent roof" switch in the height step keeps what it is: the plan hatches the room and lists the roof, the walk asks for no photos of it, and the model draws it see-through in a fixed pale color instead of the glare in the photos. See [architecture](architecture.md#floor-plan-traced-with-ar-floor-plants). _Still open_: try it on the real patio; the frame's bars; a skylight over part of an ordinary ceiling, and a tray ceiling (a recess with its own height), which would need an outline traced on the ceiling.
14. **Narrow rooms (done, first version).** In a real test a kitchen about 2 m across could not be finished: a meter from a wall, a phone held level sees only its middle band, and the walk only said that the wall was missing. Now it says whether the wall's top or its bottom is missing and asks to tilt the phone up or down along it. See [architecture](architecture.md#a-room-walked-with-ar-tracking-walk-pattern). _Still open_: try it in the real kitchen; a wide-angle lens, where the phone has one ARCore can use.

## 1. Space scanner

Capture a whole room with its large objects (appliances, tables, chairs, furniture), reconstruct it on the PC, scale it with tape measurements, and get floor plans plus movable furniture blocks for remodeling proposals.

1. Photosphere-style guided capture from several places — done
2. Processing, where the user chooses (see below): reconstruction, scaling, floor plans

3. Large-object detection as editable boxes
4. Viewer on phone and PC; DXF/glTF export

### Kinds of space (done)

A space has a kind only where it changes capture, measurements or processing (`src/kinds.ts`):

| Kind                         | Capture                                                                                  | Tape measurements (required)  | Processing hints (in the export)             |
| ---------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------- |
| Indoor room                  | Photosphere at 4 places                                                                  | length, width, ceiling height | exhaustive matching                          |
| Open outdoor (garden, patio) | Photosphere at 6 places; overcast, windless day advised                                  | length, width (no ceiling)    | exhaustive matching, mask the sky            |
| Stairs                       | Walking path: one photo per step going up, then a second pass going down                 | step rise, step tread, width  | sequential matching (photos form a sequence) |
| Facade                       | Walking path along the sidewalk: straight on, then turned ~35° left and right (3 passes) | facade width                  | sequential matching, mask the sky            |

Stairs and facades cannot be captured with the photosphere: on a stair there is no room to turn around, and a facade is only seen from one side. Planned processing follow-ups: link a stairs space to the floors it connects, and mask moving vegetation and people outdoors.

### Where processing runs: the user decides

Not every user has a computer, so processing can run in either place, chosen per capture:

| Option            | Runs on                                                                           | Speed                                                                                 | Result                                                                             |
| ----------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **On this phone** | The PWA itself (WebAssembly, WebGPU when available), in the background, resumable | Slow: minutes to tens of minutes per room [ESTIMATED, to be measured on a Galaxy A22] | Scaled floor plan, wall heights, openings and large-object boxes; lighter 3D model |
| **On a PC**       | Local engine installed once (NVIDIA GPU if present, CPU otherwise)                | Faster                                                                                | Same, plus a dense, detailed 3D mesh                                               |

Phone processing leans on what the capture already knows: photos are grouped by place, and each place's orientation comes from the sensors, which shrinks the search the reconstruction has to do. It works on downscaled photos and keeps memory bounded so it fits a mid-range phone. Cloud processing was considered and rejected (2026-12-14): free tiers shrink without notice (Oracle halved its Always Free Arm allowance in 2026) and photos of a home's interior would leave the user's devices. Both options read the same capture format and produce the same project format, so a room processed on the phone can later be refined on a PC.

### Color

Models keep the real colors from the photos (textures stored in the GLB):

- **PC:** dense mesh with photo textures (e.g. OpenMVS texturing), close to how the room looks.
- **Phone:** lighter model with lower-resolution color.
- **Large objects:** shown as simple boxes for planning, with the option to show the scanned, colored piece instead.
- **Viewer:** toggle between real colors and a flat, clean view that is easier to read for plans and measurements.

Quality depends on the capture: even light gives even colors; lamps and windows in the frame cause bright patches.

### File formats

Standard, open formats only, so models from other apps can come in and ours can go out.

| Use                                    | Format                                           | Notes                                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 3D models (rooms and objects), primary | **glTF 2.0 / GLB**                               | Open Khronos standard; works in web viewers and in Android AR (WebXR, Scene Viewer). Units are meters by spec. Our metadata (measurement status, object labels) goes in glTF `extras`.                 |
| Import of models from other apps       | GLB/glTF, OBJ, PLY, STL; USDZ where feasible     | Covers photogrammetry apps (Polycam, KIRI, Scaniverse exports), COLMAP/OpenMVS output and 3D catalogs. Files with unknown or wrong scale ask the user for one real dimension; sizes are never assumed. |
| Export to other tools                  | GLB, OBJ, USDZ (for iPhone AR Quick Look)        |                                                                                                                                                                                                        |
| 2D floor plans                         | DXF (CAD) and SVG (done for plans drawn with AR) |                                                                                                                                                                                                        |
| Point clouds                           | PLY                                              | Raw reconstruction output                                                                                                                                                                              |
| Project                                | `.zip` with `project.json` + GLB files + photos  | Same idea as the capture archive (`manifest.json`)                                                                                                                                                     |

### Quick measuring tool (planned)

A way to measure without a tape, for quick checks and to give a capture a scale when tape measurements are missing. Results are always labelled `ESTIMATED`; tape values stay `MEASURED` and always win when both exist.

- **AR ruler (camera only):** WebXR `immersive-ar` with the `hit-test` feature in Chrome on Android, backed by ARCore (the Galaxy A22 is on Google's ARCore list, without the Depth API). The user taps two points on a detected surface and the app shows the distance. ARCore gets real-world scale from the motion sensors, so no reference object is needed. Accuracy is best on well-lit, textured surfaces at short range and degrades with distance and on blank walls or glass; the expected error is a few centimeters, to be measured in a pilot against the tape before the UI promises any figure. Not available on iPhone Safari or on desktop.
- **Reference object in the photo:** the user picks a calibrated object that lies flat in the same plane as what is measured: a bank card (ID-1, 85.60 × 53.98 mm), a letter (215.9 × 279.4 mm) or A4 (210 × 297 mm) sheet, or a printed marker. The app finds its corners, corrects perspective and scales the plane. This works on any device, including from a single photo, but only for things in that plane.
- **The user's hand is not a good reference:** it is not flat or rigid and its apparent size changes with pose. It can be offered as a rough "about one hand span" hint only, never to scale a model.
- **Scaling captures:** an AR-ruler distance or a reference object in the photos can scale a reconstruction when no tape value was entered; the model is then marked `ESTIMATED` scale. A later option is to record ARCore camera poses during capture (WebXR raw camera access) so the reconstruction gets metric scale directly.

## 2. Object scanner (done, first version)

Scan a single object, for example a table in a store, and generate a scaled 3D model of it.

- **Capture (done):** the inverse of the space flow. Instead of standing in the middle and looking out, the user walks around the object in three rings (chest height, from above, from low down); the app shoots at evenly spaced positions around it (orbit capture, `orbit.ts`). One tape measurement (the longest side) sets the scale; width and height are optional.
- **Processing (done):** same PC engine and pipeline; the analysis finds the object where the photos look, the surface it stands on and its footprint, sets its axes and scale, and cuts the mesh down to the object (`object-analysis.ts`, `cropTriangles`).
- **Independent of projects (done):** an object needs no project and no space. Scanned objects live in their own object library (the Objects tab), synced like spaces, so the user can scan a table in a store and only later, optionally, place it in any space of any project.
- **Use in a space (done):** place the object in a processed space: it shows at its real size, with its own model, as a box the user can drag and turn, to see whether it fits before buying. Planned next: clearances to walls and other furniture shown as numbers.
- **Choose the object by tapping it (done):** the user taps the object in the live camera (common objects are marked before the tap); a model on the phone outlines it in about 0.2 s and the app follows it live through the capture, keeping its outline with every photo, so processing (phone or PC) knows exactly which object was meant. See [Choosing the object](architecture.md#choosing-the-object-orbit-pattern).
- **Small objects with a still phone: on the scan mat (done).** On phones with AR the mat is now offered next to AR, for small objects: the object stands on the printed mat, the mat turns on a plate in front of the still phone, and the markers give every photo's place and the scale whatever the object looks like. A turn too fast for sharp photos is told from the markers. Not yet tried on the Galaxy A22 since the mat was first tried there (it took no photos; the preview resolution was raised in #15).
- **Small objects turned in the hand (developers only):** the phone stays still and the user turns the object in three turns; photos are taken when the object has turned enough, and the engine places them from the object's texture with everything else masked out; the phone measures the turn between photos from matched details. See [Turning a small object in the hand](architecture.md#turning-a-small-object-in-the-hand-hand-pattern).
- **Processing on the phone (done, first version):** no PC needed and the photos never leave the device. See [Processing an object on the phone](#processing-an-object-on-the-phone) below.
- **Rooms processed on the phone (done, first version):** a room walked with AR tracking becomes walls, floor, ceiling, doors and windows on the phone, textured from the photos. See [Processing a walked room on the phone](architecture.md#processing-a-walked-room-on-the-phone). First real test and ideas to improve it: [Rooms processed on the phone: first real test](room-phone-field-test.md).

### Processing an object on the phone

The PC engine matches features between photos (COLMAP) and builds a dense mesh (OpenMVS): too heavy for a mid-range phone in a browser. The orbit capture already knows where each photo was taken from (compass heading and pitch, always facing the object), so the phone builds the object's **visual hull** instead: the shape that fits inside the object's outline in every photo. Steps (`phone-worker.ts`, then the pure `phone-object.ts`):

1. **Cut the object out of each photo.** When the user chose the object by tapping it, its outline was already kept with each photo while capturing. Otherwise U²-Net small (`u2netp`, Apache-2.0, 4.6 MB), a salient-object model run by ONNX Runtime Web (MIT) in WebAssembly, in a worker, outlines what stands out; the region nearest the middle of the photo is kept and its holes filled (`segment.ts`).
2. **Place the photos** (`hull.ts`, `calibrate`): the sensors give each camera's direction; its position is the ring's walk radius back from the aim point. What the sensors cannot give or get wrong (field of view, each ring's radius and aim height, compass drift of each photo) is refined by making the outlines agree with each other, on small masks. Photos that still disagree (a bad mask) are left out.
3. **Carve the shape** in a 72³ voxel grid: a voxel stays when at least 85 % of the photos that see it have it inside the outline, which tolerates a few bad masks. Surface nets and Taubin smoothing turn it into a mesh (`mesh.ts`).
4. **Color** each vertex from the photos that face it most squarely and see it (a small depth map per photo hides parts behind others), blended.
5. **Axes and scale** as the PC engine does for objects: standing on y = 0, longest side along X, scaled by the tape values (`scale.ts` is shared with the engine). The GLB has per-vertex colors and an unlit material, and the same `ModelResult` in its extras.

Limits, said in the viewer (warning `phoneShape`): hollows that no photo sees through (the space under a table top between its legs, seen only from the sides and above) can come out filled; colors are approximate; dimensions other than the taped one are `ESTIMATED`. On synthetic captures (a 120 × 60 × 75 cm table, compass errors up to 8°) width comes out within 15 % and height within 20 % [ESTIMATED from tests, not yet measured on a real capture]. The first run downloads about 8 MB (WebAssembly and model, compressed), cached afterwards. ONNX Runtime runs single-threaded: threads would need cross-origin isolation, which Google sign-in does not allow. WebGPU is not used: the model is small, and the WebGPU build of the runtime is twice the download.

### Making AR object scans robust (in progress)

Every object result so far comes from simulations; none has been checked against a real capture (rooms have [their first real test](room-phone-field-test.md)). In order:

1. **Photos lined up with each other (done).** AR tracking wanders a centimeter or two and the strict hull cut the object down; each photo's camera is now moved to fit the others (`alignViews`, [architecture](architecture.md#with-ar-tracking-ar-pattern)).
2. **A real capture replayed (next).** An exported capture (.zip: photos, outlines, every camera) processed on the PC with the same code, to see which step fails on real photos (outlines, poses or carving), written down like the rooms' test.
3. **Outlines that agree.** The outline model stops between a plain object's lit top and its shaded side, takes squares of a patterned table, or joins the object with its shadow; each outline missing a part cuts that part everywhere. The carved shape drawn into each photo can guide its outline again, and a photo's edges can be refined by color inside the crop.
4. **Hollows and flat objects.** The hull fills what no photo sees through (inside a cup, between a chair's legs) and makes flat objects too tall. Points triangulated from the photos with the known cameras (`room-points.ts`) can empty the space the camera rays cross before reaching them, as the room layout does; and the WebXR depth API, if the Galaxy A22 offers it, would give depth directly.
5. **Textures.** One color per vertex is blurry; the rooms' texture code (`room-texture.ts`, `glb-textured.ts`) can give objects pictures too, with the photos' brightness matched first.
6. **Finer shape and a live preview.** 96³ or 128³ in the worker if a phone's time allows; a coarse hull drawn during the capture so missing parts show before leaving.

### A capture that finds the room on its own (researching)

Tracing by hand is slow and hard where furniture covers the walls, as in a narrow kitchen with appliances, a counter and wall cabinets. The plan is to measure the room instead of tapping it, all on the phone (slower processing is fine; no PC needed):

1. **Is the phone's depth good enough? (done: the test)** ARCore's depth reaches the page through WebXR depth sensing, shipped in Android Chrome; Google reports over 85 % of active ARCore phones support its Depth API. Its accuracy on a given phone is not known until measured, and the one independent figure found (a mean error of 23–30 cm on an older phone, in one scene) is poor. The AR test now measures it against the tape (see [architecture](architecture.md#fewer-choices)). Without depth, Depth Anything V2 Small (Apache-2.0, runs in the browser with Transformers.js) estimates depth from the photos, scaled by the AR hits.
2. **One walk, painted as it goes.** The depth fused into a voxel grid while walking, the room drawn over the camera as it fills in, so what is missing shows.
3. **Walls, floor and ceiling fitted to the depth**, as planes through thousands of points, and each corner where two walls meet, whether or not it shows. A kitchen's wall is fitted from the strips that show: between the counter and the wall cabinets, and above them; one hidden floor to ceiling is taken from the cabinets' front and their depth (taped once, or 60 cm), `ESTIMATED`.
4. **Doors, windows and arches** as holes in a wall's plane where the depth goes through, told apart by a segmentation model run on the photos (ADE20K's 150 classes include wall, floor, ceiling, door, windowpane, cabinet, refrigerator, countertop, stove, column, stairs): a door has a leaf, a window glass, an arch nothing; a round top from the hole's outline. UperNet-ConvNeXt (MIT) is the candidate; SegFormer's ADE20K weights are for research only and are not used.
5. **Furniture in its own shape**: what stands out of the floor and walls cut into pieces, each a simplified mesh in its colors, named by the segmentation; boxes stay as a view for laying out a room.
6. **A plan to check, not to draw**: the corners, openings and columns found are shown on a 2D plan to correct; tracing by hand stays for what was not found.

Not used: SpatialLM (its weights are non-commercial), MASt3R and DUSt3R (non-commercial), VGGT and RoomFormer (need a PC's GPU), WebXR plane detection (still a developer trial in Chrome).

### Scanning objects with the phone's AR tracking (testing)

ARCore, through WebXR in Android Chrome, knows where the phone is from the room itself, so it could place each photo without the scan mat. Whether it is good enough depends on the phone: Settings → Tests → "Test augmented reality tracking" (`views/ar-test.ts`, numbers in `ar-stats.ts`) opens a session, asks the user to walk round a table for about 20 seconds, and reports the share of frames tracked, the frame rate, the largest jump, and the camera picture's size (WebXR Raw Camera Access). The verdict is "good" with at least 90 % tracked, no jump over 5 cm and a camera picture of at least 720 px on its short side [ESTIMATED]. A capture mode is built only if the Galaxy A22 passes. Nothing is recorded or sent.

### Object from a single photo (planned, after the object scanner)

For furniture the user does not have in front of them (for example a table seen online), generate an approximate 3D model from one photo and place it in a scanned space.

- **How:** an open image-to-3D model runs in the PC engine. It reconstructs the visible side from the photo and _invents_ the hidden sides. The result is a plausible shape, not a measurement.
- **Scale:** the photo carries no scale. The app asks for at least one real dimension (from the seller's listing or a tape) and scales the model to it. Every other size of the model is labelled `ESTIMATED`; only the entered value is `MEASURED` (or `PENDING` if missing, in which case the model is not placed).
- **Honesty in the UI:** the model is marked "approximate, generated from a photo" wherever it appears, and fit checks against walls and furniture use the entered dimensions, not the generated geometry alone.
- **Runs on:** PC only. These models need a GPU; the phone path is not planned.

Candidate models, checked on 2026-12-14 against their own repositories:

| Model                         | License                                                                                                                          | GPU memory (per its README)                   | Fits a 6 GB GPU?                |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------- |
| TripoSR (VAST / Stability AI) | MIT                                                                                                                              | ~6 GB for one image; also runs on CPU, slowly | Yes, at the limit; CPU fallback |
| Stable Fast 3D (Stability AI) | Stability AI Community License: free for research, personal use, and businesses under US $1M revenue; revocable, not open source | ~6 GB                                         | Yes, at the limit               |
| Hunyuan3D 2 mini (Tencent)    | Tencent Hunyuan 3D community license: excludes the EU, UK and South Korea; extra terms above 1M monthly users                    | ~6 GB shape only; ~16 GB with texture         | Shape only                      |
| Hunyuan3D 2.1 (Tencent)       | Same Tencent terms                                                                                                               | 10 GB shape, 29 GB shape + texture            | No                              |
| TRELLIS (Microsoft)           | MIT (some CUDA submodules have their own licenses)                                                                               | 16 GB minimum                                 | No                              |
| TRELLIS.2 (Microsoft)         | MIT (depends on nvdiffrast, NVIDIA license)                                                                                      | 24 GB minimum                                 | No                              |

**Decision:** default to **TripoSR** (MIT, fits 6 GB, CPU fallback), so the feature works for every user and stays free with no license risk. Stable Fast 3D can be an optional engine for better textures. Larger models (TRELLIS, Hunyuan3D 2.1) are only an opt-in for users with 16 GB+ GPUs, never a dependency. Re-check licenses and memory figures before implementation; this field changes fast.

## 3. Augmented reality preview (planned)

Show a scanned object in the real room through the phone camera, at true scale. Chrome on Android supports WebXR with plane detection and hit-testing on ARCore devices (the Galaxy A22 is ARCore certified), so this can stay a free web feature with no native app or paid service.

All modes must remain free: static web app, processing on the user's own devices (phone or PC), open-source tools only.
