# Sub-project 3 — Three.js Renderer Design

**Status:** design (program-level approved via the 3D-physics greenlight; this scopes SP3 specifically).

**Goal:** Make the deterministic 3D race *visible* — render `vertical@v1`'s course geometry and the marbles tumbling down it in real 3D, driven by the `Points` channel the sim already emits, then flip production to the 3D course. Final art/Polish-motif/audio polish is explicitly deferred to sub-project 4; SP3 targets a clean, readable, watchable 3D render.

## Scope

In scope:
- Ship course geometry to the client from the single Go source (no TS re-implementation).
- A Three.js scene: course meshes (floors, walls, funnel rails, bumpers, divider), marbles, finish marker, lighting, and a camera that frames the descending action.
- 3D playback: interpolate `frame.points` over wall-clock time (mirroring the existing 1D `playback.ts`).
- Graceful fallback: courses without `points` (the oval) keep the current 2D canvas.
- Flip the production descriptor to `vertical@v1` once the renderer is live.

Out of scope (→ sub-project 4): sparks/dust/trails, bloom/motion-blur post-processing, screen-shake, slow-mo finish, the Polish/sci-fi art direction (materials, decals, eagle emblem), audio. SP3 emits/keeps the data hooks (`Events`) but renders at most a minimal placeholder cue.

## Architecture

### Geometry delivery — `GET /api/course`
The course collider geometry lives only in Go (`internal/sim`). Rather than duplicate it in TypeScript (drift risk) or export it through wasm (complexity), add a **read-only HTTP endpoint** that serializes the course for a track:

```
GET /api/course?track=vertical&version=v1&n=8
→ 200 {
    "gravity":   [0,-9.8,0],
    "centerline":[[x,y,z], ...],
    "gates":     [0.3,0.55,0.8,1.0],
    "spawns":    [[x,y,z], ...],
    "colliders": [
       {"kind":"plane",   "n":[0,1,0], "d":0},
       {"kind":"box",     "center":[..],"half":[..],"axes":[[..],[..],[..]]},
       {"kind":"sphere",  "center":[..],"r":0.9},
       {"kind":"capsule", "a":[..],"b":[..],"r":0.6}
    ]
  }
→ 404 {"error":"UNKNOWN_COURSE","detail":"..."} for an unregistered track
```

The DTO is built in the `sim` package by a `Course.Describe()` that type-switches over the concrete collider types (`Plane`/`Box`/`Sphere`/`Capsule`) into tagged structs. This keeps geometry single-sourced: the same builder that feeds the physics feeds the renderer. The endpoint is pure/idempotent (a course is a deterministic function of `track,version,n`), so it is safely cacheable and needs no round state.

The client fetches the course once per `(track,version,n)` and caches it; geometry is static for a course.

### Render path selection
`RoundView` becomes a thin switch:
- If the live snapshot's `outcome.timeline` frames carry `points` → mount `Race3D` (the new Three.js view).
- Else → keep the existing 2D `<canvas>` path unchanged (oval, or any pre-flip round).

This makes the flip reversible and keeps the always-green oval working.

### `Race3D` component (`web/src/race/Race3D.tsx`)
- One `THREE.WebGLRenderer` + `Scene` + `PerspectiveCamera`, created once, torn down on unmount; a single RAF loop.
- **Course meshes** built once from the `/api/course` payload:
  - `box` → `BoxGeometry` oriented by its axes (build a basis matrix from the three axis vectors).
  - `sphere` → `SphereGeometry`.
  - `capsule` → `CapsuleGeometry` aligned A→B.
  - `plane` → skipped for the unbounded floor planes (the box floors are the visible ground); a large finite quad only if a course uses a bare plane as its ground (the production course does not).
- **Marbles**: one mesh per marble (≤ ~12), colored by `marbleColor(id,count)` (reuse existing). Each RAF, positions come from `points3DFrameAt(timeline, virtualT)`.
- **Camera**: frames the whole course at rest (BETTING/SETTLED) and, during RACING, eases toward the centroid/leader of the pack as it descends (a smooth follow that keeps the field and the upcoming obstacle in view). Deterministic-independent (camera math is cosmetic, never feeds outcomes).
- **Lights**: a hemisphere light + one directional light for shape; a simple finish-line marker at the last centerline point.
- Resize-aware (observe container size); capped device-pixel-ratio for perf.

### 3D playback math (`web/src/race/playback.ts`)
Add, alongside the 1D helpers, pure functions:
- `points3DFrameAt(tl: Frame[], t: number): [number,number,number][]` — same clamp + linear-interpolation logic as `frameAt`, but lerping each of the 3 components of `frame.points`. Returns `[]` when frames lack points.
Kept canvas/Three-free for unit testing.

### The flip
Change `live.DefaultDescriptor` to build `vertical@v1` (8 marbles, random form), leaving the function-injection seam intact so a future config/env can pick the track. The money/markets/settle layers are descriptor-agnostic (they consume `Finish`/`Checkpoints`), and the odds Monte-Carlo already simulates whatever descriptor it is given — so the flip needs no downstream changes. Provably-fair is unaffected (same commit/seed/verify flow; the WASM verifier already handles `vertical@v1`).

## Data flow

```
server: round → sim.SimulateCourse(vertical@v1, seed) → Outcome{Finish,Checkpoints,Timeline[{t,positions,points}]}
        /api/state  → snapshot (timeline w/ points once RACING)
        /api/course → static geometry DTO

client: fetch /api/course once → build course meshes
        SSE state change → refetch snapshot
        RAF: virtualT = elapsed since RACING start
             marblePositions = points3DFrameAt(timeline, virtualT)
             camera eases toward pack; renderer.render(scene)
```

## Error handling
- `/api/course`: unknown track → 404 `UNKNOWN_COURSE`; missing/!int `n` → 400. Never panics on a bad query.
- `Race3D`: if the course fetch fails, fall back to the 2D view (don't blank the screen); log once. If WebGL is unavailable, fall back to 2D.
- Marble count / points length mismatch → render what is consistent, skip extras (never throw in the RAF loop).

## Testing
- Go: `Course.Describe()` round-trips every collider kind with correct tags/fields; `/api/course` returns 200 + well-formed JSON for `vertical@v1`, 404 for unknown, 400 for bad `n`. Determinism: two calls byte-identical.
- TS: `points3DFrameAt` — endpoints, midpoint interpolation, empty/lacking-points, clamp past the end. (Three.js scene wiring itself is integration-verified in the browser, not unit-tested.)
- Browser smoke (chrome-devtools MCP against prod after deploy): a RACING round shows marbles descending the 3D course; no console errors; SETTLED holds the final frame with the winner.
- Full `go test -race ./...` + `make wasm-verify` + `npm test`/`npm run build` stay green; the flip keeps every existing money/settle test passing.

## Risks
- **Perf**: ≤ 12 marbles + a few dozen static meshes is trivial for WebGL; cap DPR and reuse geometries/materials.
- **Orientation bugs**: box axis → Three.js matrix is the fiddly part; verify with the `/api/course` data and a visual smoke test.
- **The flip changes what every visitor sees.** It is the deliberate reveal and is reversible (revert the one-line descriptor or the render-path switch). Deploy behind a verified browser smoke test.
