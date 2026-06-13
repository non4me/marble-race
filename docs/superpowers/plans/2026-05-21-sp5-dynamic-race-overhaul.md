# SP5 — Dynamic Race Overhaul Implementation Plan

> Execution: build it ALL, single final deploy ("one big reveal"). Verify in-browser
> by watching a full race from RACING start AND a mid-race page load (sync proof).

**Goal:** Turn the primitive, slow, mis-synced straight-slide into a dynamic, twisty,
flag-themed marble race that actually plays its full length however you open the page.

**Origin:** User feedback 2026-05-21 — (1) camera bad (side, occluded) → want top-down +
leader focus, all balls visible; (2) race feels ~10s → too short; (3) track primitive,
no funnels/pop-ups/bends/drops, no intrigue, balls slow/braked; (4) balls should be
colorful flag-styled + emblem, recognizable; (5) randomize start positions each race +
a "lottery" intro between races.

**Locked choices (from user):** Flags + emblem decals · Dynamic camera (top-down when
bunched, angled-chase on drops/funnels) · build-all-then-reveal.

**Hard invariant (do NOT break):** `commit=sha256(seed)`, seed revealed at SETTLED,
WASM verifier (same Go sim compiled to wasm) re-derives. Money depends only on
`Outcome.Finish`/`Checkpoints`. Re-lock golden + `make wasm-verify` for the new course.

---

## Root-cause findings (verified 2026-05-21)

- **"10 seconds" = client sync bug.** During RACING the browser receives the FULL
  ~90s timeline (2720 frames, confirmed live). But `RoundView.tsx:133` sets
  `raceStartRef = performance.now()` the moment the *client* first sees RACING — so a
  mid-race page load replays from the top of the course while the server settles on its
  own clock, snapping the marbles to the finish after ~10-15s. Snapshot carries no
  server-elapsed field. → Fix: server advertises `race_elapsed_ms`; client syncs to it.
- **Primitive course.** `vertical@v2` segments all point ~`{0,-0.6,1}` — a single
  straight diagonal in X. No bends, no drops, funnels barely converge. Slopes 0.6 →
  slow terminal velocity ("заторможено"). Marbles finish bunched in 69-85s of dull roll.

---

## Tasks

### T1 — Sync fix: server-authoritative RACING elapsed
- Modify: `internal/live/orchestrator.go` — add `racingStartedAt time.Time`, set in the
  state-transition hook when entering `StateRacing`.
- Modify: `internal/live/snapshot.go` — add `RaceElapsedMs int64 \`json:"race_elapsed_ms"\``;
  compute `time.Since(racingStartedAt)` when state>=RACING (0 otherwise), clock-injected for tests.
- Modify: `web/src/api/types.ts` — `race_elapsed_ms?: number`.
- Modify: `web/src/race/RoundView.tsx` — set `raceStartRef = performance.now() - race_elapsed_ms`
  on every RACING snapshot (continuous resync), not once per round.
- Test: Go snapshot test (elapsed grows with injected clock); web playback test for the offset.

### T2 — Flag identity system (shared by board/2D/3D)
- Create: `web/src/race/flags.ts` — 8 flag identities `{name, bands:[colors], emblem}` (e.g.
  Poland, Italy, Germany, France, Japan, Brazil, Argentina, Netherlands). Export
  `flagFor(id)`, `flagDominant(id)` (hex), `flagLabel(id)`.
- Modify: `web/src/race/marbleColor.ts` — `marbleColor(id)` returns `flagDominant(id)` so the
  board legend / bet slip / 2D dots still match the 3D balls. Keep signature; update test.
- Modify consumers as needed: `RoundView.tsx` (2D), `MarketsPanel.tsx` (legend).

### T3 — Flag+emblem marble textures (3D)
- Create: `web/src/race/flagTexture.ts` — canvas-draw a flag (bands/cross/sun per identity)
  + emblem/number, return `THREE.CanvasTexture`.
- Modify: `Race3D.tsx` — marble material uses `map: flagTexture(id)`, modest emissive of the
  dominant hue (identity reads through walls; flag still legible; not blown white by bloom).

### T4 — Dynamic camera (3D)
- Modify: `Race3D.tsx` — each frame compute leader (max course-progress marble) + pack
  spread. Two rigs: NEAR-TOP-DOWN (high Y, small -X/-Z, look at centroid) when bunched;
  ANGLED-CHASE (behind+above leader, look ahead down-course) when spread/steep. Blend by an
  eased weight; lerp position+target so cuts are smooth. Raise camera above wall height so
  obstacles never occlude the pack.

### T5 — Course `vertical@v3` (twisty/drops/funnels/fast) + re-lock  ← biggest, iterate
- Create: `internal/sim/course_vertical_v3.go` — serpentine descent: switchback bends
  (dir changes in X), near-vertical DROP chutes (fast accel), converging FUNNELS, branch
  dividers, bumper fields. Steeper average slope (fast, varied) but no stall traps; outer
  walls banked/tall enough to contain marbles through turns.
- Helpers: reuse addFunnel/addBumpers/addDivider; add bend handling (turn dir, keep cursor
  continuity, widen outer wall on turns).
- Create tests: `course_vertical_v3_test.go` (well-formed, registered, spawns distinct,
  on-track: max lateral deviation < halfWidth across seeds), `..._invariant_test.go`
  (≥38/40 finish, duration band, ≥ ~6/40 lead changes, no guard hits).
- Re-lock: add to `golden3DCourses()`, regenerate `testdata/golden3d/vertical_v3.json`,
  add to `scripts/verify-wasm-determinism.sh` + the wasm-verify DESCRIPTORS, run
  `make wasm-verify` (native==wasm).
- Flip: `deploy/docker-compose.castle.yml` → `MARBLE_VERSION=v3`; size `MARBLE_RACING_SEC`
  to the measured descent; re-check `MARBLE_ODDS_N` cost for v3.

### T6 — Seed-derived random start positions (provably-fair)
- Modify: `internal/sim/simulate3d.go` — before the jitter loop, draw a Fisher-Yates
  permutation from the SAME RNG (`int(rng.Float64()*(i+1))`), assign
  `bodies[i].Pos = course.Spawns[perm[i]] + jitter`. Same Go code → wasm-identical. This
  changes outcomes (re-lock covers it). Add a test: permutation deterministic per seed,
  differs across seeds, stays a valid permutation.

### T7 — "Lottery" intro between races (cosmetic, renderer-only)
- Modify: `Race3D.tsx` (or a sibling) — during non-RACING (SCHEDULED/BETTING) show the 8
  flag marbles tumbling in a lottery drum, then dropping into the start slots as RACING
  begins. Pure cosmetic; never touches outcome. Keep cheap (reuse marble meshes).

### T8 — Ship
- `go test ./...`, web `npm run build` + `vitest run`, `make wasm-verify`.
- Single deploy to Castle. Verify in-browser: (a) open at RACING start → full dynamic
  descent; (b) reload mid-race → still runs to the real finish (sync proof); (c) flags +
  emblems legible; (d) camera shows all balls, cuts on drops; (e) lottery intro plays;
  (f) seed reveal + fairness intact. Re-check Castle load (odds burst).

---

## Progress
- [x] T1 sync fix — server `race_elapsed_ms` (orchestrator.racingStartedAt + snapshot) + client `raceStartFromElapsed` continuous resync; Go + web tests green
- [x] T2 flag identity — flags.ts (8 identities, Poland-led, distinct dominants); marbleColor→flagDominant (signature kept); tests rewritten; full web suite 66 green
- [x] T3 flag textures — flagTexture.ts (sphere flag skin + emblem; camera-facing number badge sprite, always-on-top to beat occlusion); Race3D marble material uses map+emissiveMap; web build + 67 tests green
- [x] T4 dynamic camera — cameraRig.ts (arc-length progress, top-down↔chase blend by spread OR drop-steepness, leader-biased focus); Race3D render loop eases toward rig; 7 rig tests + 74 web green
- [ ] T5 course v3 + re-lock
- [ ] T6 random starts
- [x] T7 lottery intro — LotteryIntro.tsx (spherical wireframe drum, flag marbles tumbling) + pure unit-tested lotteryDrum.ts; pre-race states only, shares Race3D's WebGL gate. (Detail in SP6 spec D-4.)
- [ ] T8 ship + verify

## Issues / notes
- **2026-05-21 PIVOT (user directive):** T5/T6 superseded. Instead of one hand-authored `vertical@v3`,
  the track is now **procedurally assembled per race from a seed-derived sequence of fixed node types**
  (straight, turns, funnel, trampoline, drop, bumpers + dynamic seesaw/platform/mine). Dynamics level **C**
  (moving seesaws + platforms) chosen. Design + phasing in
  `docs/superpowers/specs/2026-05-21-sp6-procedural-dynamic-track-design.md`. T1–T4 reused unchanged;
  SP5 T6 spawn permutation already implemented & golden-stable (gated by `Course.RandomizeSpawns`).
  Throwaway hand-authored v3 diagnostic showed the stall cause: junction gaps at bends → self-contained
  nodes fix it. Continue under the SP6 phasing (A static → B timed → C moving → D renderer+ship).
- (log surprises, stalls, fairness gotchas here as I go)
