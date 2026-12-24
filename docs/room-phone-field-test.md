# Rooms processed on the phone: first real test and how to improve

First real room walked with AR on the Galaxy A22 and processed on the phone (v0.14.0, December 2026). This page keeps what was seen, the likely causes, and ideas to make the model more accurate. Capture ideas 1 and 2 (tracing the room and marking doors and windows by tapping) are built: as a floor plan of their own ([architecture](architecture.md#floor-plan-traced-with-ar-floor-plants)), and at the start of the walk, where the processing takes the walls and openings from them ([architecture](architecture.md#processing-a-walked-room-on-the-phone)). Not yet tried on a real room. The rest is not built yet.

## What was seen

- The model came out better than earlier attempts: a closed room with textured walls, floor and ceiling, about 3.0 m wide and 2.97 m high (`ESTIMATED`, not yet checked with a tape).
- Two warnings: `wallsNotFound` (the outline came from the edge of the AR floor hits, not from walls found in the photos) and `openingsUnsure`.
- Coloured boxes: a large one (amber, the selected one) and two small blue ones.
- Black and smeared patches on the floor and the lower part of the walls.
- Windows were not found reliably: a picture on the wall may have been taken for a window, and the real window has curtains.

## Likely causes

- **Boxes.** They are the furniture blocks found from level surfaces that AR detected between 0.25 and 1.3 m above the floor (`furnitureTops` in `room-model.ts`): the large one is probably a bed or table top, the small ones shelves or seats. Amber means the box is selected; the others are blue. They are meant to be moved or deleted, but nothing says what they are, and a box is drawn even for a small or wrong surface.
- **Walls from the floor edge.** With `wallsNotFound`, the walls stand on the boundary of the floor hits, which follows furniture and plants rather than the walls. The photos are then projected onto a plane that is not where the wall is, which smears pictures and plants along the wall.
- **Black patches.** Textures take, for each square of a surface, the median of the 3 photos that see it best, and only other walls count as blocking the view. Furniture, plants and the dark gap under a bed are not known as obstacles, so the floor under them and the bottom of the walls behind them get the colour of what stands in front (often dark). Underexposed frames (the camera adapting at the start of the walk) can add to it. Squares that no photo saw get the mean colour, not black, so black is a seen colour.
- **Windows.** A window is found from camera rays that pass through the wall (glass, daylight) and from the contrast around its edges. Drawn curtains stop the rays and look like a flat wall; a framed picture has strong edges and a different colour, like a window. Without depth (the A22 has no ARCore Depth API) both look alike.

## Ideas: capture

1. **Trace the room.** Before or after the walk, the user taps each corner where a wall meets the floor (AR hit test, a few centimetres of error each). That gives exact walls in any shape and removes the main cause of smearing. Optional: tap the ceiling once for the height. Built (#29); since v0.15.0 a room walked without a trace gets its corners from the photos instead (creases of the floor and the ceiling with the walls, `room-corners.ts`), so tapping is the fallback.
2. **Mark doors and windows by tapping.** While walking, tap two opposite corners of each door or window (hit tests on the wall plane); the processing then only refines them. Pictures are never confused, and curtains do not matter.
3. **Use AR plane detection.** Chrome's WebXR `plane-detection` gives vertical planes as polygons; where available they are direct evidence of walls. Check on the A22 first.
4. **Live coverage map.** Show a small plan with the walls found so far and ask to point at walls with no evidence, so `wallsNotFound` is fixed while the user is still in the room.
5. **Capture hints.** Open curtains and switch on the lights; lock exposure after the first second; drop frames that are too dark or blurred.

## Ideas: processing

1. **Obstacles in textures.** Use the triangulated points and the furniture boxes as obstacles: a photo whose ray to a wall or floor square passes through them is not used for that square. Fill squares that no clear view saw from their neighbours (inpainting) instead of with the mean colour.
2. **Exposure balance.** Match the brightness of overlapping photos before taking the median, and leave out very dark frames.
3. **Windows versus pictures.** A picture lies on the wall plane (rays stop at the wall all across it); a window is recessed (hits behind the plane at its edges), brighter in daylight, and usually wider at the bottom. Score those cues, and ask the user to confirm doubtful openings with a thumbnail ("Window / Picture / Door").
4. **Furniture from points.** Cluster the points in front of the walls and above the floor into objects (bed, table, sofa, plant) instead of only level tops, with a size filter so tiny surfaces do not become boxes.

## Idea: layers and an empty room

Build the model as separate layers, each a node in the GLB that the viewer can show or hide:

- **Structure:** walls, floor, ceiling.
- **Openings:** doors and windows (as cut-outs plus frames).
- **Furniture:** boxes or scanned meshes of large objects.
- **Decor:** pictures, plants and small items found on walls and floor.

Hiding furniture and decor would show the space empty for planning a remodel. For that the structure textures must be made without what stands in front (processing idea 1) and the hidden parts filled in (inpainting the floor and wall pattern), and marked as filled so the user knows they were not seen.

## Suggested order

1. Trace the room by tapping corners (fixes walls, smearing and most measurements).
2. Mark doors and windows by tapping, with confirmation of doubtful ones.
3. Obstacles and exposure in textures (fixes black patches).
4. Layers in the GLB and the viewer, then the empty-room view.
5. Furniture from points.
