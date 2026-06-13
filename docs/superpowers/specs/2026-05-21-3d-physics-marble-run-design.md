# 3D Physics Marble-Run — Spectacle Overhaul (Program Design)

**Status:** design, awaiting review
**Date:** 2026-05-21
**Owner:** CC (with Vladimir)

## 1. Motivation

The live demo (`marbles.troyanenko.com`) is functionally complete — provably-fair
rounds, markets, wallet, in-running settlement — but the *race itself* is a flat
2D lane-strip (`web/src/race/RoundView.tsx`, Canvas2D bars sliding left→right).
Zero excitement. The goal: replace the visualization with a **spectacular, real
3D physics marble-run** — marbles rolling under gravity top-to-bottom through a
non-linear "polygon" course (chutes, funnels, ramps, branches, bumpers,
unexpected obstacles), colliding like real marbles, on a course that fills the
browser, with a cinematic camera and heavy effects (sparks, dust, trails, bloom,
motion-blur, screen-shake, slow-mo finish). Art direction: **sci-fi / industrial
test-rig with Polish motifs** (white-red neon palette, wycinanki/Łowicz emissive
decals, stylized eagle emblem, Polish UI labels — fitting since the demo is in
PLN).

## 2. The load-bearing constraint: provably-fair ⇒ obstacles must be *server-simulated*

The round's outcome (winner + per-checkpoint ranking) is committed before betting
(`commit = sha256(seed)`) and re-derivable by anyone post-settlement via the WASM
verifier. **Decision (path 1, confirmed):** to make obstacles genuinely
consequential — a marble that falls into a funnel or takes the slow branch
actually loses — the course physics must be part of the **server simulation**,
deterministic from the seed. A purely decorative client-side obstacle layer was
rejected: with a gravity-fed vertical course, a viewer would immediately see the
visual contradict the provable result ("that marble was stuck, how did it win?").

Therefore the existing 1D distance integrator (`internal/sim/sim.go`) is replaced
by a **deterministic 3D rigid-body sim** that produces the same kind of authority
it does today (Finish + Checkpoints), plus the 3D motion data the renderer needs.

### What stays untouched (critical)

The money + fairness-market layer depends **only** on `Outcome.Finish` and
`Outcome.Checkpoints`. As long as the new sim still emits those, the following are
unchanged: `internal/markets`, `internal/odds`, `internal/settle` (incl. Phase 8
in-running), `internal/round` lifecycle, `internal/wallet`, `internal/bet`,
`internal/store`, and the HTTP/SSE API contract. The in-running settler (Phase 8)
depends on a scalar progress channel + `CheckpointCrossTime`; we preserve that by
emitting a per-marble **progress fraction** alongside the 3D transforms (see §4).

This bounds the blast radius: the change is **sim internals + the Frame/Timeline
contract + the WASM verifier rebuild + a new renderer**. Everything between is
inert.

## 3. Determinism model (the crux of correctness)

The sim is compiled both to a native Go binary (server) and to `GOOS=js
GOARCH=wasm` (the in-browser verifier, already wired in Phase 7). The two **must**
produce byte-identical `Finish`/`Checkpoints`. Rules:

- **Fixed timestep.** Keep an integer-Hz fixed `dt` (start at the current
  `stepHz=240`; raise to 480 if tunneling forces it). No variable/wall-clock dt.
- **All randomness from the existing ChaCha20 `RNG`**, drawn in a fully
  state-independent order. Today each marble draws exactly one float per step in
  MarbleID order; the 3D sim keeps a fixed per-step draw schedule so consumption
  never depends on collision state.
- **Float ops restricted to the IEEE-754 correctly-rounded set:** `+ - * /`,
  comparisons, and `math.Sqrt` (correctly rounded, identical native vs wasm).
  **No `math.Sin/Cos/Pow/etc.` in the authoritative path** — their wasm
  implementations are not guaranteed bit-identical. Any needed curve/rotation math
  uses our own polynomial/quaternion arithmetic over the allowed ops. (Renderer
  may use anything; it is not authoritative.)
- **Deterministic collision resolution order:** broadphase pairs and contacts are
  sorted by `(bodyIndexLow, bodyIndexHigh)` / `(marble, colliderIndex)` before
  resolution; no map iteration in the hot path.
- **Golden tests** (extend `internal/sim/testdata/golden`): fixed seeds → frozen
  Finish/Checkpoints; native and wasm runs asserted equal in CI.

Risk + mitigation: if `math.Sqrt` ever diverges or perf in wasm is poor, fall back
to a fixed-point or carefully-bounded integer accumulator for the progress/ranking
channel. Verified cheap: ~12s × 240 Hz × 8 spheres with analytic colliders ≈ 2.3k
steps — trivial in-browser.

## 4. Data contract change (`Outcome` / `Frame`)

> **Implementation note (sub-project 1, as built):** the change shipped as a
> purely *additive* one rather than the rename sketched below. `Frame.Positions`
> is **kept** and reused as the `[0,1]` progress channel (so Phase 8 in-running
> settlement, `PositionsAt`/`CheckpointCrossTime`, and the existing 2D renderer
> need no change); `Frame` gains `Points [][3]float64` (3D world positions) and
> `Outcome` gains `Events []Event`. The `Progress`/`Transforms` field names in
> the sketch below were not used — `Positions`+`Points` carry the same data with
> zero downstream churn. The 3D sim is `sim.SimulateCourse`; the WASM verifier
> dispatches to it for any registered course.

Today: `Frame{T float64; Positions []float64}` (1D track fraction). New:

```go
// Frame is one playback sample. Progress drives game logic (in-running
// settlement, checkpoint cross-time); Transforms drive the 3D renderer.
type Frame struct {
    T          float64       `json:"t"`
    Progress   []float64     `json:"progress"`   // [0,1] arc-length along the course centerline, index 0 == marble 1
    Transforms []Transform   `json:"transforms"` // world pose per marble (renderer)
}

type Transform struct {
    Pos  [3]float64 `json:"pos"`  // world position (x,y,z)
    Quat [4]float64 `json:"quat"` // orientation (x,y,z,w) for rolling
}

// Outcome adds optional Events (renderer FX cues; not authoritative).
type Outcome struct {
    Finish      []domain.MarbleID   `json:"finish"`
    Checkpoints [][]domain.MarbleID `json:"checkpoints"`
    Timeline    []Frame             `json:"timeline"`
    Events      []Event             `json:"events,omitempty"`
}

type Event struct {
    T      float64        `json:"t"`
    Kind   string         `json:"kind"`   // "funnel_enter" | "collision" | "branch" | "big_air" | ...
    Marble domain.MarbleID `json:"marble"`
}
```

- **`Progress`** preserves Phase 8: `sim.PositionsAt`/`CheckpointCrossTime` operate
  on it exactly as on today's `Positions`. The in-running ticker, settlement, and
  the existing markets need **no change**.
- **`Transforms`** are render-only. Sampling rate raised to ~30–60 Hz for smooth
  playback (still small: 8 marbles × 60 Hz × 12 s × 7 floats ≈ 40k floats per
  race; quantize/compress later if needed).
- **`Events`** let the renderer time sparks/shake/slow-mo off the authoritative
  run without re-deriving physics. Deterministic, but excluded from the fairness
  assertion (verifier checks Finish/Checkpoints only).
- Frontend `web/src/api/types.ts` mirrors are updated to match; `playback.ts` adds
  transform interpolation beside the existing progress interpolation.

## 5. Physics scope (deliberately minimal & robust)

- **Bodies:** N identical spheres (marbles), radius r, semi-implicit Euler under
  gravity. Per-marble seeded jitter (tiny initial position/velocity offset + a
  small "form" bias as rolling resistance) so outcomes vary by seed — this is the
  3D successor to today's `Forms`.
- **Static world = analytic colliders only:** planes/ramps (oriented boxes),
  funnels (cone/cylinder sections), bumpers (static spheres/capsules), walls.
  Sphere-vs-primitive narrowphase is cheap, robust, and easy to keep
  deterministic — **no triangle-mesh narrowphase** in the authoritative sim. (The
  *visual* mesh can be arbitrarily detailed; physics uses the primitive proxy.)
- **Continuous collision:** swept-sphere vs primitive (or substeps) to prevent
  tunneling on fast descents.
- **Marble-marble:** sphere-sphere with restitution + positional projection,
  resolved in sorted pair order.
- **Course centerline:** an explicit polyline used to compute each marble's
  `Progress` (nearest-point arc-length / total length) and to place checkpoint
  gates. Branches resolve progress on the merged centerline so ranking is
  well-defined across alternate paths.

## 6. Course / "polygon" model

A track is authored as an ordered list of **segments** (chute, funnel, ramp,
S-curve, branch+merge, bumper field, drop, finish basin), each contributing
collider primitives + a centerline contribution. First course `vertical@v1`:
top-to-bottom gravity run, ~12 s, tuned so (a) no marble is structurally trapped,
(b) lead changes occur (branches with different lengths, bumpers that scatter the
pack), (c) checkpoint gates sit at meaningful spots so CHECKPOINT_LEADER and the
other markets stay interesting. Versioned via `track_version` (any geometry/const
change bumps it — same fairness rule as today).

## 7. Renderer (Three.js)

Replaces `RoundView.tsx`'s Canvas2D. Plays back the authoritative `Transforms`
(interpolated), renders the course mesh, and layers spectacle:

- **Camera director:** follows the pack/leader down the course, dramatic angles at
  branches and big drops, slow-mo + push-in at the finish line.
- **Materials/lighting:** PBR marbles (glossy, per-marble emissive color from
  `marbleColor`), industrial course materials, neon strip lighting, HDR environment
  for reflections.
- **Post-processing:** bloom, motion-blur, subtle chromatic aberration on
  overtakes, vignette; screen-shake on heavy collisions/`big_air` events.
- **Particles/FX (timed off `Events`):** sparks on collision, dust on landings,
  speed-trail ribbons, finish-line burst.
- **Full-screen takeover:** at `RACING` the race canvas expands to fill the
  viewport; HUD overlays live position order, the in-running odds (still fed by the
  existing snapshot/SSE refetch from Phase 8), and the fairness commit/seed strip.
- **Fallback:** if WebGL/WebGPU is unavailable, keep a minimal 2D fallback so the
  app never hard-fails.

Art direction (Polish sci-fi) is a **reskin layer** over the same geometry:
white-red neon, wycinanki/Łowicz emissive decals on panels, stylized eagle
emblem, Polish labels. Swappable without touching physics or layout.

## 8. Decomposition into sub-projects (each gets its own spec → plan)

Dependency order 1 → 2 → 3; 4 is polish.

1. **3D physics sim core + contract** (`internal/sim`): deterministic engine,
   sphere/analytic colliders, seeded form/jitter, fixed-step integrator, new
   `Frame`/`Outcome` (Progress + Transforms + Events), checkpoint gates on a
   centerline, golden + native-vs-wasm determinism tests, **WASM verifier rebuilt**
   on the new sim (outcome-equality check unchanged in spirit). *Unblocks
   everything; preserves Finish/Checkpoints so all downstream code is inert.*
2. **Course model + `vertical@v1`** (`internal/sim` track authoring): segment
   format, the first polygon course, tuning for fairness + drama + ~12 s, gate
   placement. Develops alongside (1) using the engine.
3. **Three.js renderer** (`web/src/race` rework + deps: `three`, postprocessing,
   a particle lib): transform playback, course mesh, camera director, materials,
   post-FX, particles, full-screen takeover, HUD, fallback. Consumes (1)'s data.
4. **Art + Polish motifs + audio** (optional polish): textures, emissive decals,
   eagle emblem, SFX/music. Can fold into (3) or stand alone.

## 9. Risks

- **WASM float determinism** (esp. `sqrt`): mitigated by the restricted op-set and
  CI native-vs-wasm golden equality; fixed-point fallback for the ranking channel
  if needed.
- **Tunneling** on fast spheres: swept collision / higher substep rate.
- **Timeline payload size**: quantize transforms (float32 / int16-packed) if the
  snapshot grows uncomfortable.
- **Renderer perf on weak devices**: quality tiers (disable bloom/MB on low-end),
  2D fallback.
- **Course fairness bugs** (a structurally-trapped marble): golden replays + an
  invariant test that every seed yields a full finishing permutation within the
  step guard (the current sim already enforces this; carry it forward).

## 10. Out of scope (for now)

Real money/KYC/HSM (still play-money demo); multiple concurrent tracks; user-chosen
camera; betting on obstacle-specific events. The seed-reveal timing and
commit/reveal scheme are unchanged.

---

**Next:** on approval, write the detailed implementation plan for **Sub-project 1**
(3D physics sim core + contract) first — it is the foundation and the riskiest
(determinism), and it unblocks the renderer.
