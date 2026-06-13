# Sub-project 2 — `vertical@v1` Course (the real polygon)

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use `- [ ]` tracking.

**Goal:** Author the first production marble-run course — a top-to-bottom gravity descent with funnels, ramps, a branch+merge, and bumper fields — using the sub-project 1 engine, tuned so every seed yields a full finishing permutation, lead changes happen, and the race lasts ~10-15 virtual seconds.

**Architecture:** Pure data + a builder in `internal/sim`. A small **segment authoring helper** composes collider primitives + centerline points + spawns into a `Course`, registered as `vertical@v1`. No engine changes (sub-project 1 is frozen). Prod default stays `oval@v1` until sub-project 3; this course is available and golden-locked but not yet wired into round creation.

**Tech Stack:** Go 1.26, the existing `Course`/`Collider`/`Centerline`/`SimulateCourse`. Determinism rules from sub-project 1 carry over (analytic colliders only, fixed step, `+ - * / sqrt`).

---

## Task 1: Segment authoring helper
**Files:** Create `internal/sim/segment.go`, `internal/sim/segment_test.go`

A course is easier to reason about as a vertical stack of segments, each owning a centerline span and some colliders. The helper accumulates them and emits a `Course`.

- [x] **Test first:** a `courseBuilder` that starts at a top point, appends two `chute` segments (a straight sloped box floor with side walls), and builds. Assert: centerline is monotonic in descent (each point lower in Y than the previous), colliders include both floors + walls, `Build(gates, n)` returns a `Course` with n spawns above the first segment and the requested gate fractions.
- [x] **Implement** `courseBuilder` with:
  - `func newCourseBuilder(start Vec3) *courseBuilder`
  - `addFloor(dir Vec3, length, width, thickness float64)` — appends an OBB floor along unit `dir` from the cursor, plus two wall OBBs at ±width/2, advances the cursor and centerline.
  - `cursor() Vec3`, `Build(gates []float64, spawns []Vec3, gravity Vec3) Course`.
  - Geometry uses only `+ - * / sqrt` (`Vec3` methods) and a deterministic orthonormal-basis helper `frame(dir Vec3) (right, up Vec3)` that avoids transcendentals (cross with the world up, fall back to world X if `dir` is vertical).
- [x] Run `go test ./internal/sim/ -run Segment`. Commit `feat(sim): segment authoring helper for courses`.

## Task 2: `frame` orthonormal basis (determinism-safe)
**Files:** Modify `internal/sim/segment.go`; Test in `internal/sim/segment_test.go`

- [x] **Test first:** `frame(dir)` returns `(right, up)` such that `right`, `up`, `dir` are mutually orthonormal (dot products ~0, lengths ~1) for a sloped dir, a near-vertical dir, and a horizontal dir. No NaNs.
- [x] **Implement** `frame` via `right = worldUp × dir` (or `worldX × dir` when `dir` ∥ worldUp), normalized; `up = dir × right`. Only `+ - * / sqrt`.
- [x] Run tests. Commit `feat(sim): determinism-safe orthonormal frame for segment placement`.

## Task 3: `vertical@v1` geometry
**Files:** Create `internal/sim/course_vertical.go`, `internal/sim/course_vertical_test.go`

The course, top to bottom (cursor descends): **drop-in chute → funnel (two converging angled walls) → bumper field (3-5 static spheres) → branch (wide vs narrow parallel chutes that re-merge) → final basin chute to the finish line.** Gates at the funnel exit, mid bumper field, branch merge, and finish.

- [x] **Test first:** `verticalV1(n)` returns a `Course` with: ≥5 colliders, exactly 4 gates `[g1<g2<g3<1.0]` ascending with last == 1.0, n spawns, gravity downward, centerline length > 0 and net descent (last centerline point Y < first by a wide margin).
- [x] **Implement** `verticalV1(n int) Course` using `courseBuilder` + extra colliders (funnel walls as angled `Box`, bumpers as `Sphere`, branch as two parallel floored boxes). Register `"vertical@v1": verticalV1` in `courseBuilders`.
- [x] Run `go test ./internal/sim/ -run Vertical`. Commit `feat(sim): vertical@v1 course geometry`.

## Task 4: Fairness + drama invariants
**Files:** Create `internal/sim/course_vertical_invariant_test.go`

- [x] **Test first / property test:** over ~40 seeds with `verticalV1(8)`:
  - Every `Checkpoints[g]` is a full permutation of 1..8 (no marble structurally trapped) — already guaranteed by `finalizeGates`, but assert no marble *fails to actually cross* the final gate (i.e. its progress reached 1.0) for at least, say, ≥90% of seeds. If a seed leaves marbles stuck, the geometry needs widening.
  - **Lead changes:** the marble leading at gate 0 is NOT the winner in at least a few of the 40 seeds (course is not a pure drag race).
  - **Duration band:** the timeline's last `T` is within [6, 25] virtual seconds across all seeds.
- [x] **Tune** `verticalV1` constants until the invariants hold (widen funnels/branch, adjust slope, bumper radius/placement, friction is fixed in the engine so tune geometry/slope). Re-run.
- [x] Commit `test(sim): vertical@v1 fairness + drama invariants`.

## Task 5: Golden-lock `vertical@v1`
**Files:** Modify `internal/sim/simulate3d_golden_test.go`; add `internal/sim/testdata/golden3d/vertical_v1.json`; modify `scripts/wasm-verify.mjs` + `scripts/verify-wasm-determinism.sh`

- [x] Generalize the golden test to iterate over a table of `{courseID, version, descriptor}` (test@v1 and vertical@v1), writing one golden file per course. Run with `-update` to freeze `vertical_v1.json`.
- [x] Extend the wasm verifier script to also replay the `vertical@v1` descriptor/seeds against `vertical_v1.json` (native==wasm for the production course). Run `make wasm-verify`.
- [x] Commit `test(sim): golden + native==wasm lock for vertical@v1`.

## Task 6: Deploy validation (no default flip)
- [x] `go test -race ./...` green; `make wasm-verify` green.
- [x] Redeploy to Castle (validates vertical@v1 compiles into wasm). Confirm prod still creates `oval@v1` rounds (no behavior change) and `/api/health` 200.
- [x] Update sub-project 2 plan checkboxes. Commit.

---

**Exit:** `vertical@v1` exists, is fairness/drama-validated, golden + native==wasm locked, and compiles to wasm in prod — but rounds still use the oval. Sub-project 3 (Three.js renderer) renders its `Points`/`Events` and flips the default for the visual reveal.

---

## As-built notes (2026-05-21)

- **Builder vs. spec sketch:** the funnel/branch are composed with `Capsule` rails and off-centre `Box`/`Sphere` placements via the `frame` helper (Tasks 1–2) rather than per-feature segment types. Floors all share `vFloorWidth` so narrowing never creates a ledge a marble can roll off.
- **Drama mechanism:** lead changes come from the bumper field + an **off-centre divider** (`divOff=1.3`) that makes one lane narrower/slower. The initially-planned dedicated lane bumper was removed — it formed a V-pocket with the divider that trapped one marble per ~45% of seeds (diagnosed at world `(-0.7, 15.4, 31.2)`, progress ~0.737). Replacing it with the asymmetric divider gave **40/40 completion, 25/40 lead changes, 14.3–20.2 s**.
- **Determinism contract:** all `vertical@v1` constants are version-bump-relevant (documented in `course_vertical.go`). Golden files: `testdata/golden3d/{test_v1,vertical_v1}.json`; `make wasm-verify` replays both. `test_v1.json` was byte-unchanged by the golden-test table refactor.
- **No default flip:** round creation still builds `oval@v1`; `vertical@v1` is registered and wasm-built but inert until sub-project 3 wires the renderer and flips the descriptor for the reveal.
