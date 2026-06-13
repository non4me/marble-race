# SP8 — Presentation polish + bigger marbles Implementation Plan

> **For agentic workers:** Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the live v4 race read like a real marble race — billiard-numbered balls that visibly roll, a live standings panel, an end-of-race camera turnaround, and doubled ball size.

**Architecture:** Phase 1 is pure frontend (zero provably-fair impact): bake numbers into the sphere skin, roll the meshes, add a DOM standings overlay, add a finish-cam blend. Phase 2 doubles the simulation marble radius (a fairness-affecting change) and re-locks goldens + wasm-verify.

**Tech Stack:** React 19 + three@0.184 (web), Go 1.26 sim, Castle/Traefik deploy.

---

## Phase 1 — Frontend (no fairness impact)

### Task 1: Billiard numbers baked onto the sphere skin
**Files:** Modify `web/src/race/flagTexture.ts`; modify `web/src/race/Race3D.tsx`; modify `web/src/race/LotteryIntro.tsx`; modify `web/src/race/flagTexture.test.ts`.

- [ ] Bump `FLAG_SIZE` to 256 (crisper numbers), add `drawNumberDiscs(ctx, id, size)` drawing a white disc with a black number at the equator (v=0.5) at u≈0.25 and u≈0.75 (two antipodal spots, billiard-style), call it at the end of `flagTexture`.
- [ ] Remove the floating `Sprite` badge block from `Race3D.tsx` (the `numberBadgeTexture`/`badge` lines) and drop the now-unused import.
- [ ] Remove the floating `Sprite` badge block from `LotteryIntro.tsx` and drop the `numberBadgeTexture` import.
- [ ] Remove `numberBadgeTexture` from `flagTexture.ts` and update `flagTexture.test.ts` to stop importing/asserting it.

### Task 2: Marbles roll instead of slide
**Files:** Modify `web/src/race/Race3D.tsx`.

- [ ] In the render loop, keep a `prevPos: THREE.Vector3[]` cache; each frame compute `disp = cur - prev`, and if `disp.length() > 1e-5` rotate the mesh with `mesh.rotateOnWorldAxis(cross(UP, dispDir).normalize(), disp.length()/MARBLE_RADIUS)`. Update the cache after.

### Task 3: Live standings panel
**Files:** Create `web/src/race/Standings.tsx`; modify `web/src/race/RoundView.tsx`; modify `web/src/styles.css`.

- [ ] `Standings` runs its own rAF reading `frameAt(timeline, getVirtualTime())`, ranks marbles by descent distance (desc), and renders rank chips (rank number + colored dot + marble id). Re-render only when the ordered id list changes.
- [ ] In `RoundView`, wrap the 3D branch in a `.race-3d-wrap` (position: relative) and mount `<Standings>` absolutely at the top.
- [ ] CSS for `.race-3d-wrap`, `.standings` (gray translucent bar, top of scene), `.standings .chip`.

### Task 4: End-of-race camera turnaround
**Files:** Modify `web/src/race/cameraRig.ts`.

- [ ] In `computeRig`, after the top/chase blend, compute `wFinish = smoothstep(0.94, 0.995, leaderProg/track.total)` and blend `position`/`look` toward a finish rig positioned beyond the last centreline point looking back up-course at the field centroid (so finishers + stragglers are both framed).

### Task 5: Build, deploy, verify
- [ ] `cd web && npm run build` (typecheck + bundle) and `npm run test` for the touched units.
- [ ] Deploy to Castle; screenshot-study the live race (numbers on balls, rolling, standings panel, finish turnaround).

## Phase 2 — Double ball size (fairness-affecting)

### Task 6: Radius 0.4 → 0.8 + re-tune
**Files:** Modify `internal/sim/simulate3d.go`, `internal/sim/course_vertical.go`, `internal/sim/course_procedural.go`, `internal/sim/course_procedural_v4.go`, `web/src/race/Race3D.tsx`, `web/src/race/LotteryIntro.tsx`.

- [ ] `marbleRadius 0.4→0.8`; `MARBLE_RADIUS 0.4→0.8` in both web scenes.
- [ ] `vSpawnSpread 7.0→12.0`; `openingSpawns` along-stagger `i*0.45→i*0.9`; `pV4TubeMargin 0.4→0.8`.
- [ ] `go test ./internal/sim` for containment/duration/fairness; adjust constants until `TestVerticalV4Contained` + `MinDuration` + `FairnessAndDrama` pass.
- [ ] `make golden` re-lock, `make wasm-verify`, re-measure duration band, adjust `MARBLE_RACING_SEC` if needed, redeploy, screenshot-verify.
