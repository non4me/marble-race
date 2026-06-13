# Finish podium — gold/silver/bronze stepped lineup (Vlad msgs 2278–2295)

Vlad approved (msg 2295: «ок документируй и добавляй в аппликацию») the V4d podium
preview (`.tmp-verify/podium-variants.html?v=4`, `podium_v4d.jpeg`). Replace the
flat lawn lineup at the foot of the finish staircase with a raised, checker-topped
podium: marbles line up by finish place along +side; the top-3 stand on small
gold/silver/bronze steps (1st highest, far +side), place numbers 8→1 on the plinth
front (1/2/3 in their step's metal). Display-only — marbles still route by
`slotIndexForId(Outcome.Finish)`, geometry/physics/golden untouched.

## Current finale (what we're changing)
- `buildFinishStaircase` (Race3D) renders a switchback скат; marbles ease down
  `staircasePath` to `staircaseSlots` — a flat single-file lawn row at the lower-
  flight foot (`depthLo`, along +side, winner furthest +side). That row is the 8
  marbles in Vlad's ref image (msg 2278).
- `finaleGeom.slots` drives the `FINALE_PODIUM` camera, which auto-fits the slot
  centroid + lateral span + staircase drop, sitting in front (+downDir) looking
  back. Pure function of slots → changing slots reframes the camera for free.

## Design (minimal, low-risk)
Drop the staircase onto the plinth instead of the lawn: set
`stairDims.drop = FINISH_DROP − (plinthH + lidH)` so the lower-flight foot lands
on the **lid top**. Then `staircaseSlots` already rest at lid+radius — the flat
places (4–8) need NO Y change; only the top-3 are raised by their step height.

`finaleLineup.ts` (pure, unit-tested):
- `PodiumDims { plinthH, lidH, stepB, stepS, stepG }`.
- `podiumStepRaise(p)`: gold(p0)=stepG > silver(p1)=stepS > bronze(p2)=stepB > 0.
- `podiumSlots()` = `staircaseSlots()` with slots 0/1/2 raised by their step.
- `podiumPath()` = `staircasePath()` with the terminal waypoint swapped to the
  podium slot (so the marble rolls down the stairs, then up its step if top-3).
- `podiumLayout()` = scenery descriptors in staircase-LOCAL (s,d,yRel) coords:
  plinth box, checker lid box, 3 step boxes (at slot 0/1/2 s), and 8 number
  positions on the +downDir front face. Built via `stairWorld`/the same group
  yaw as the staircase → geometry can't drift from the slots (sand-path lesson).

`Race3D.tsx`:
- `buildPodium(end, downDir, radius, stairDims, pod, env)` — builds plinth (slate),
  checker lid (CanvasTexture), gold/silver/bronze step blocks (metallic, reuse the
  staircase RoomEnvironment PMREM so metal reads), and number emblems on the front
  (1/2/3 alpha-masked from the SAME step material so the colour matches exactly —
  the lesson from msg 2292; 4–8 flat pale-gold). Local frame + yaw, mirrors
  `buildFinishStaircase`.
- Finale setup: shrink `stairDims.drop`, build podium, `finalePaths`←`podiumPath`,
  `slots`←`podiumSlots`, `finaleGeom.slots`←podium (camera reframes itself).

## Steps
1. finaleLineup.ts: PodiumDims + podiumStepRaise + podiumSlots + podiumPath +
   podiumLayout. Unit tests (slots monotonic along side, top-3 raised & winner
   highest, flat 4–8 equal Y, path terminal == slot, layout spans the line).
2. Race3D.tsx: buildPodium + wire finale. Keep buildFinishStaircase.
3. `npm run build` + `npx vitest run src/race/`. Deploy castle. Browser-verify
   SETTLED finale (podium framed, top-3 on steps, numbers readable, marbles by
   place), and that the race/BO/BC are unaffected.

## Out of scope
No sim/outcome change → no golden regen. Camera framing constants may need a small
tweak after first live look (the FINALE_PODIUM fit auto-adapts to the raised slots).
