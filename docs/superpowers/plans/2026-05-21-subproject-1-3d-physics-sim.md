# Sub-project 1 — Deterministic 3D Physics Sim Core + Contract

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use `- [ ]` tracking.

**Goal:** Build a deterministic 3D rigid-body marble sim (spheres + analytic colliders, gravity, fixed step) that emits the existing authority (`Finish`/`Checkpoints`) plus 3D render data, reproducible byte-identically in the WASM verifier. Do it without changing live behavior: the 1D oval keeps running until sub-project 2 flips the default.

**Architecture:** New pure code under `internal/sim` (vec math → colliders → world integrator → centerline progress → course → `SimulateCourse`). Additive contract change: `Frame` gains `Points [][3]float64`, `Outcome` gains `Events`. `Positions` (already a [0,1] progress fraction) is reused as the progress channel, so Phase 8 / markets / settle / 2D renderer are untouched.

**Tech Stack:** Go 1.26, ChaCha20 RNG (existing), float ops restricted to `+ - * / sqrt` + comparisons in the authoritative path (no `math.Sin/Cos/Pow`). `GOOS=js GOARCH=wasm` verifier (existing Phase 7 build).

**Determinism contract:** fixed `dt`; fixed RNG draw schedule (independent of collision state); contacts/pairs resolved in sorted index order; no map iteration in the hot path; golden native==wasm equality in CI.

---

## Task 1: Vec3 math
**Files:** Create `internal/sim/vec3.go`, `internal/sim/vec3_test.go`

- [x] **Test first:** `Add/Sub/Scale/Dot/Cross/Len/LenSq/Normalize/DistSq`; assert `Normalize` of zero returns zero (no NaN); `Len` uses `math.Sqrt`. Cross-product right-hand rule on basis vectors.
- [x] **Implement** `type Vec3 struct{ X,Y,Z float64 }` with the above methods, pure, only `+ - * /` and `math.Sqrt`.
- [x] Run `go test ./internal/sim/ -run Vec3`. Commit `feat(sim): Vec3 math (deterministic op-set)`.

## Task 2: Analytic colliders
**Files:** Create `internal/sim/collider.go`, `internal/sim/collider_test.go`

- [x] **Test first:** for a sphere at center C radius r, each collider returns `(normal Vec3, depth float64, hit bool)` — depth>0 ⇔ penetrating, normal points out of the surface toward the sphere.
  - `Plane{N, D}` (N unit, plane N·x=D): sphere above rests; sphere below penetrates by `r-(N·C-D)`.
  - `Sphere{C0,R0}` (static): contact when `|C-C0| < r+R0`.
  - `Capsule{A,B,R0}` (segment+radius): nearest-point-on-segment then sphere-sphere.
  - `Box{Center,Half,Axes}` (OBB): closest point on box to C, contact when within r.
- [x] **Implement** a `Collider` interface `Contact(center Vec3, r float64) (Vec3, float64, bool)` + the four types. Segment/box closest-point via clamped projection (only `+ - * /`, `sqrt`).
- [x] Run tests. Commit `feat(sim): analytic sphere colliders (plane/sphere/capsule/OBB)`.

## Task 3: World integrator + collision resolution
**Files:** Create `internal/sim/world.go`, `internal/sim/world_test.go`

- [x] **Test first (physical sanity, deterministic):**
  - Sphere released above a horizontal plane falls and comes to rest at `y≈r` (within tolerance) and stays (no jitter blow-up).
  - Sphere on a tilted plane accelerates downhill (x increases monotonically once moving).
  - Two spheres on a line moving toward each other separate after contact (relative velocity sign flips), momentum-plausible.
  - **Determinism:** `Step` the same `World` twice from an identical clone → identical body states (deep equal).
- [x] **Implement** `World{ Gravity Vec3; Colliders []Collider; Bodies []Body; Radius, Restitution, Friction float64 }`, `Body{ Pos, Vel Vec3 }`. `Step(dt)`:
  1. integrate: `Vel += Gravity*dt` (per-body, index order); `Pos += Vel*dt`. Use `subSteps` (default 4) of `dt/subSteps` to avoid tunneling.
  2. resolve static contacts: for each body (index order), for each collider (index order), if `Contact` hit → positional correction `Pos += N*depth`, and velocity response `Vel -= N*(N·Vel)*(1+restitution)` if moving into surface; apply tangential friction.
  3. resolve sphere-sphere: build pairs `(i<j)`, sort by `(i,j)`, resolve each (split correction, restitution along normal).
- [x] Run tests. Commit `feat(sim): fixed-step sphere world with deterministic collision resolution`.

## Task 4: Centerline progress + checkpoint gates
**Files:** Create `internal/sim/centerline.go`, `internal/sim/centerline_test.go`

- [x] **Test first:** `Centerline` from a polyline. `Progress(p Vec3) float64` returns arc-length fraction [0,1] of the nearest point on the polyline (straight line → linear; a point past the end clamps to 1; before start clamps to 0). Monotonic for points walked along the line.
- [x] **Implement** `Centerline{ Pts []Vec3; cum []float64; total float64 }`, `NewCenterline(pts)`, `Progress` (nearest segment via clamped projection, accumulate length). Pure, `sqrt` only.
- [x] **Implement** gate crossing: reuse the existing `crossing` struct + sort rule from `sim.go` but keyed on per-body **max progress** crossing each gate threshold (handles transient backtracking). Produces `cpOrder [][]MarbleID`.
- [x] Run tests. Commit `feat(sim): centerline arc-length progress + checkpoint gate ordering`.

## Task 5: Course model + a test course
**Files:** Create `internal/sim/course.go`, `internal/sim/course_test.go`

- [x] **Test first:** `Course{ Gravity; Colliders; Centerline; Gates []float64; Spawns []Vec3 }`. A built-in `testChute` (an inclined plane + side walls + one bumper, centerline down the slope, 4 gates at 0.25/0.5/0.75/1.0). Assert it has ≥2 spawns, gates sorted ascending, centerline non-degenerate.
- [x] **Implement** the course struct + `testChute(n int) Course` (spawns staggered across the top). Registry `courses map[string]Course` keyed `id@version`, with `LookupCourse`. (Real `vertical@v1` is sub-project 2.)
- [x] Run tests. Commit `feat(sim): course model + testChute fixture`.

## Task 6: SimulateCourse — the 3D race
**Files:** Create `internal/sim/simulate3d.go`, `internal/sim/simulate3d_test.go`; modify `internal/sim/outcome.go`

- [x] **Modify `outcome.go`** (additive, non-breaking):
  ```go
  type Frame struct {
      T         float64      `json:"t"`
      Positions []float64    `json:"positions"`        // [0,1] progress (game logic, Phase 8)
      Points    [][3]float64 `json:"points,omitempty"` // 3D world positions (renderer)
  }
  type Event struct {
      T      float64         `json:"t"`
      Kind   string          `json:"kind"`
      Marble domain.MarbleID `json:"marble"`
  }
  // Outcome gains:  Events []Event `json:"events,omitempty"`
  ```
- [x] **Test first:**
  - Determinism: `SimulateCourse(desc, seed)` twice → `reflect.DeepEqual`.
  - `Finish` is a full permutation of 1..N; `Checkpoints[last] == Finish`.
  - Every frame's `Positions` in [0,1], non-decreasing in max over time (pack makes progress); `Points` length == N.
  - Different seeds → different finish order (at least sometimes across a few seeds).
  - Bounded: terminates within `maxSteps`; if guard trips, still a full permutation (carry forward the existing fallback classification).
- [x] **Implement** `SimulateCourse(desc, seed) (Outcome, error)`: look up course; spawn N bodies at `Spawns` perturbed by a **fixed RNG draw schedule** (e.g. 3 draws/marble at init for a small offset; then 1 draw/marble/step for a tiny lateral nudge force so consumption is state-independent — mirrors today's contract). `Form` biases a small downhill assist (`FormScale`). Fixed `dt=1/240`, `sampleEvery` for ~30–60 Hz frames; record `Positions` (via centerline `Progress`), `Points`, gate crossings, and `Events` (funnel/collision). Stop when all past last gate or `maxSteps`.
- [x] Run `go test ./internal/sim/`. Commit `feat(sim): SimulateCourse — deterministic 3D race + Points/Events contract`.

## Task 7: Golden + native==wasm determinism
**Files:** Create `internal/sim/simulate3d_golden_test.go`, `scripts/verify-wasm-determinism.sh`; check `deploy/Dockerfile` wasm build still green

- [x] **Test first:** golden test runs `SimulateCourse` for 3 fixed seeds on `testChute`, asserts byte-identical `Finish`/`Checkpoints` against frozen JSON in `internal/sim/testdata/golden3d/` (`-update` regenerates).
- [x] **Implement** a tiny wasm harness or extend the existing verifier entrypoint so the same seeds run under `GOOS=js GOARCH=wasm` (node) and a script asserts the wasm `Finish`/`Checkpoints` equal the native golden. Wire into CI/`make test`.
- [x] Run native + wasm. Commit `test(sim): golden + native-vs-wasm determinism for SimulateCourse`.

## Task 8: Frontend type mirror (non-breaking)
**Files:** Modify `web/src/api/types.ts`

- [x] Add `points?: number[][]` to `Frame` and `events?: {t:number;kind:string;marble:number}[]` to `Outcome`. No renderer change yet (sub-project 3). `npm run build` + `npm test` stay green.
- [x] Commit `feat(web): mirror Points/Events in Frame/Outcome types`.

## Task 9: Green + deploy validation
- [x] `go test -race ./...` green; `cd web && npm run build && npm test` green.
- [x] Redeploy to Castle (validates the **wasm build path compiles the new sim** inside the distroless image) — no user-visible change yet (oval still default). Verify `https://marbles.troyanenko.com/api/health` 200 and `sim.wasm` still `application/wasm`.
- [x] Update `docs/superpowers/specs/2026-05-21-3d-physics-marble-run-design.md` note: `Positions` reused as progress channel (no rename). Commit.

---

**Exit:** deterministic 3D sim exists, fully tested, native==wasm, additive contract, prod still green on the oval. Next: sub-project 2 authors `vertical@v1` and flips the default descriptor; sub-project 3 renders `Points`/`Events` in Three.js.
