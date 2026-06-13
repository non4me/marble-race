# Sub-project 3 — Three.js Renderer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use `- [x]` tracking.

**Goal:** Render `vertical@v1` and its marbles in real 3D from the sim's `Points` channel, then flip production to the 3D course. Art/effects/Polish motifs/audio are sub-project 4.

**Architecture:** Geometry is single-sourced from Go and shipped via a read-only `GET /api/course`. A new `Race3D` React component builds Three.js meshes from that payload and animates marbles via interpolated `points`. The 2D canvas stays as fallback for courses without `points`. The flip is a one-spot change to `live.DefaultDescriptor`.

**Tech Stack:** Go 1.26 (`net/http`, `internal/sim`), React 19 + Vite, `three` (new dep), Vitest.

---

## Task 1: `Course.Describe()` geometry DTO (Go)
**Files:** Create `internal/sim/describe.go`, `internal/sim/describe_test.go`

- [x] **Step 1 — failing test** (`describe_test.go`): every collider kind serializes with the right tag/fields, and the course-level fields pass through.

```go
package sim

import "testing"

func TestCourseDescribeColliderKinds(t *testing.T) {
	c := Course{
		Gravity:    Vec3{0, -9.8, 0},
		Centerline: NewCenterline([]Vec3{{0, 10, 0}, {0, 0, 5}}),
		Gates:      []float64{0.5, 1.0},
		Spawns:     []Vec3{{1, 2, 3}},
		Colliders: []Collider{
			Plane{N: Vec3{0, 1, 0}, D: 0},
			Box{Center: Vec3{1, 2, 3}, Half: Vec3{1, 1, 1}, Axes: [3]Vec3{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}},
			Sphere{C0: Vec3{4, 5, 6}, R0: 0.9},
			Capsule{A: Vec3{0, 0, 0}, B: Vec3{0, 1, 0}, R0: 0.6},
		},
	}
	d := c.Describe()

	if d.Gravity != [3]float64{0, -9.8, 0} {
		t.Errorf("gravity = %v", d.Gravity)
	}
	if len(d.Centerline) != 2 || d.Centerline[1] != [3]float64{0, 0, 5} {
		t.Errorf("centerline = %v", d.Centerline)
	}
	if len(d.Gates) != 2 || len(d.Spawns) != 1 || d.Spawns[0] != [3]float64{1, 2, 3} {
		t.Errorf("gates/spawns = %v / %v", d.Gates, d.Spawns)
	}
	kinds := []string{"plane", "box", "sphere", "capsule"}
	if len(d.Colliders) != 4 {
		t.Fatalf("colliders = %d, want 4", len(d.Colliders))
	}
	for i, k := range kinds {
		if d.Colliders[i].Kind != k {
			t.Errorf("collider %d kind = %q, want %q", i, d.Colliders[i].Kind, k)
		}
	}
	if d.Colliders[2].R != 0.9 {
		t.Errorf("sphere r = %v, want 0.9", d.Colliders[2].R)
	}
	if d.Colliders[3].A != [3]float64{0, 0, 0} || d.Colliders[3].B != [3]float64{0, 1, 0} {
		t.Errorf("capsule a/b = %v/%v", d.Colliders[3].A, d.Colliders[3].B)
	}
}

func TestCourseDescribeDeterministic(t *testing.T) {
	c, _ := LookupCourse("vertical", "v1", 8)
	a := c.Describe()
	b := c.Describe()
	if len(a.Colliders) != len(b.Colliders) || len(a.Colliders) < 5 {
		t.Fatalf("collider count unstable/small: %d vs %d", len(a.Colliders), len(b.Colliders))
	}
}
```

- [x] **Step 2 — run, expect FAIL** (`go test ./internal/sim -run Describe`): undefined `Describe`.
- [x] **Step 3 — implement** (`describe.go`):

```go
package sim

// ColliderDesc is the JSON-friendly description of one collider. Only the fields
// relevant to its Kind are populated; the renderer switches on Kind.
type ColliderDesc struct {
	Kind   string        `json:"kind"` // plane | box | sphere | capsule
	N      [3]float64    `json:"n,omitempty"`      // plane normal
	D      float64       `json:"d,omitempty"`      // plane offset
	Center [3]float64    `json:"center,omitempty"` // box/sphere centre
	Half   [3]float64    `json:"half,omitempty"`   // box half-extents
	Axes   [3][3]float64 `json:"axes,omitempty"`   // box orthonormal axes
	C      [3]float64    `json:"c,omitempty"`      // (unused; see Center)
	R      float64       `json:"r,omitempty"`      // sphere/capsule radius
	A      [3]float64    `json:"a,omitempty"`      // capsule segment start
	B      [3]float64    `json:"b,omitempty"`      // capsule segment end
}

// CourseDesc is the JSON shape served by GET /api/course: enough geometry for a
// renderer to draw the static course. It is derived purely from a Course.
type CourseDesc struct {
	Gravity    [3]float64     `json:"gravity"`
	Centerline [][3]float64   `json:"centerline"`
	Gates      []float64      `json:"gates"`
	Spawns     [][3]float64   `json:"spawns"`
	Colliders  []ColliderDesc `json:"colliders"`
}

func v3(v Vec3) [3]float64 { return [3]float64{v.X, v.Y, v.Z} }

// Describe converts a Course into its JSON-friendly CourseDesc.
func (c Course) Describe() CourseDesc {
	d := CourseDesc{
		Gravity: v3(c.Gravity),
		Gates:   append([]float64(nil), c.Gates...),
	}
	for _, p := range c.Centerline.pts {
		d.Centerline = append(d.Centerline, v3(p))
	}
	for _, s := range c.Spawns {
		d.Spawns = append(d.Spawns, v3(s))
	}
	for _, col := range c.Colliders {
		d.Colliders = append(d.Colliders, describeCollider(col))
	}
	return d
}

func describeCollider(col Collider) ColliderDesc {
	switch t := col.(type) {
	case Plane:
		return ColliderDesc{Kind: "plane", N: v3(t.N), D: t.D}
	case Box:
		return ColliderDesc{Kind: "box", Center: v3(t.Center), Half: v3(t.Half),
			Axes: [3][3]float64{v3(t.Axes[0]), v3(t.Axes[1]), v3(t.Axes[2])}}
	case Sphere:
		return ColliderDesc{Kind: "sphere", Center: v3(t.C0), R: t.R0}
	case Capsule:
		return ColliderDesc{Kind: "capsule", A: v3(t.A), B: v3(t.B), R: t.R0}
	default:
		return ColliderDesc{Kind: "unknown"}
	}
}
```

- [x] **Step 4 — run, expect PASS** (`go test ./internal/sim -run Describe -v`).
- [x] **Step 5 — commit**: `feat(sim): Course.Describe geometry DTO for the renderer`.

## Task 2: `GET /api/course` endpoint (Go)
**Files:** Modify `internal/api/server.go`; Test `internal/api/course_test.go`

- [x] **Step 1 — failing test** (`course_test.go`): 200 + well-formed JSON for vertical@v1; 404 unknown; 400 bad n.

```go
package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHandleCourse(t *testing.T) {
	s := &Server{}
	h := s.Handler()

	t.Run("ok", func(t *testing.T) {
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, httptest.NewRequest("GET", "/api/course?track=vertical&version=v1&n=8", nil))
		if rr.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200; body=%s", rr.Code, rr.Body.String())
		}
		var body struct {
			Gravity    [3]float64 `json:"gravity"`
			Colliders  []struct{ Kind string `json:"kind"` } `json:"colliders"`
			Centerline [][3]float64 `json:"centerline"`
			Spawns     [][3]float64 `json:"spawns"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &body); err != nil {
			t.Fatalf("bad json: %v", err)
		}
		if body.Gravity[1] >= 0 || len(body.Colliders) < 5 || len(body.Spawns) != 8 {
			t.Errorf("unexpected course: %+v", body)
		}
	})
	t.Run("unknown track", func(t *testing.T) {
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, httptest.NewRequest("GET", "/api/course?track=nope&version=v9&n=8", nil))
		if rr.Code != http.StatusNotFound {
			t.Errorf("status = %d, want 404", rr.Code)
		}
	})
	t.Run("bad n", func(t *testing.T) {
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, httptest.NewRequest("GET", "/api/course?track=vertical&version=v1&n=0", nil))
		if rr.Code != http.StatusBadRequest {
			t.Errorf("status = %d, want 400", rr.Code)
		}
	})
}
```

- [x] **Step 2 — run, expect FAIL** (route missing → 404 for the ok case too, or compile error).
- [x] **Step 3 — implement**: add the import `"github.com/vt/marble-race-betting/internal/sim"` and `"strconv"` to `server.go`, register the route in `Handler()` after `/api/state`:

```go
	mux.HandleFunc("GET /api/course", s.handleCourse)
```

and the handler:

```go
// handleCourse serves a course's static geometry for the renderer. It is pure:
// a course is a deterministic function of (track, version, n), so the response
// is cacheable and needs no round state.
func (s *Server) handleCourse(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	track := q.Get("track")
	version := q.Get("version")
	n, err := strconv.Atoi(q.Get("n"))
	if err != nil || n < 2 || n > 64 {
		writeErr(w, http.StatusBadRequest, "INVALID_REQUEST", "n must be an integer in [2,64]")
		return
	}
	course, ok := sim.LookupCourse(track, version, n)
	if !ok {
		writeErr(w, http.StatusNotFound, "UNKNOWN_COURSE", "no course "+track+"@"+version)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=300")
	writeJSON(w, http.StatusOK, course.Describe())
}
```

- [x] **Step 4 — run, expect PASS** (`go test ./internal/api -run Course -v`).
- [x] **Step 5 — commit**: `feat(api): GET /api/course serves static 3D course geometry`.

## Task 3: 3D playback interpolation (TypeScript)
**Files:** Modify `web/src/race/playback.ts`; Test `web/src/race/playback.test.ts`

- [x] **Step 1 — failing test** (append to `playback.test.ts`):

```ts
import { points3DFrameAt } from "./playback";
import type { Frame } from "../api/types";

const tl3d: Frame[] = [
  { t: 0, positions: [0, 0], points: [[0, 0, 0], [10, 0, 0]] },
  { t: 2, positions: [1, 1], points: [[2, 0, 0], [10, 4, 0]] },
];

describe("points3DFrameAt", () => {
  it("returns [] when frames lack points", () => {
    expect(points3DFrameAt([{ t: 0, positions: [0] }], 0)).toEqual([]);
  });
  it("returns first frame at/under start", () => {
    expect(points3DFrameAt(tl3d, -1)).toEqual([[0, 0, 0], [10, 0, 0]]);
  });
  it("clamps to last frame past the end", () => {
    expect(points3DFrameAt(tl3d, 99)).toEqual([[2, 0, 0], [10, 4, 0]]);
  });
  it("lerps each component at the midpoint", () => {
    expect(points3DFrameAt(tl3d, 1)).toEqual([[1, 0, 0], [10, 2, 0]]);
  });
});
```

- [x] **Step 2 — run, expect FAIL** (`cd web && npx vitest run src/race/playback.test.ts`): `points3DFrameAt` not exported.
- [x] **Step 3 — implement** (append to `playback.ts`):

```ts
// points3DFrameAt linearly interpolates each marble's 3D world position
// (frame.points) at virtual time t, clamped to the timeline range. Returns []
// when the timeline has no 3D points (e.g. the 2D oval course).
export function points3DFrameAt(tl: Frame[], t: number): [number, number, number][] {
  if (tl.length === 0 || !tl[0].points) return [];
  const lerp3 = (
    a: number[],
    b: number[],
    f: number,
  ): [number, number, number] => [
    a[0] + (b[0] - a[0]) * f,
    a[1] + (b[1] - a[1]) * f,
    a[2] + (b[2] - a[2]) * f,
  ];
  if (t <= tl[0].t) return tl[0].points!.map((p) => [p[0], p[1], p[2]]);
  const last = tl[tl.length - 1];
  if (t >= last.t || !last.points) return (last.points ?? tl[0].points!).map((p) => [p[0], p[1], p[2]]);
  let hi = 1;
  while (hi < tl.length && tl[hi].t < t) hi++;
  const a = tl[hi - 1];
  const b = tl[hi];
  if (!a.points || !b.points) return [];
  const f = (t - a.t) / (b.t - a.t || 1);
  return a.points.map((p, i) => lerp3(p, b.points![i], f));
}
```

- [x] **Step 4 — run, expect PASS** (`npx vitest run src/race/playback.test.ts`).
- [x] **Step 5 — commit**: `feat(web): points3DFrameAt 3D playback interpolation`.

## Task 4: `Race3D` component + render-path switch
**Files:** Create `web/src/race/Race3D.tsx`, `web/src/race/courseGeometry.ts`; Modify `web/src/race/RoundView.tsx`, `web/package.json`

- [x] **Step 1 — add the dependency**: installed `three@^0.184.0` + `@types/three@^0.184.1`; `npm run build` succeeds.
- [x] **Step 2 — course fetch helper** (`courseGeometry.ts`): typed `CourseDesc`/`ColliderDesc` mirror + `fetchCourse(track, version, n)` calling `GET /api/course`, memoized in a module `Map` keyed `track@version:n`; rejected lookups drop from the cache so they can be retried. Covered by `courseGeometry.test.ts` (3 tests: parse, memoize, error-not-cached).
- [x] **Step 3 — build meshes** (`Race3D.tsx`, `buildCourseGroup`): box→`BoxGeometry` with `Matrix4.makeBasis(axes)`+`setPosition`; sphere→`SphereGeometry` at center; capsule→`CapsuleGeometry(r,|B-A|)` with `quaternion.setFromUnitVectors(+Y, dir)` at midpoint; plane skipped. Cool metallic wall material + warm obstacle material.
- [x] **Step 4 — scene + loop**: `WebGLRenderer` (DPR≤2), hemisphere+directional lights, finish torus at the last centerline point, marbles `SphereGeometry(0.4)` colored by `marbleColor`. RAF loop reads a `getVirtualTime()` callback (RoundView owns timing), sets positions from `points3DFrameAt`, hides marbles with no point, eases `lookTarget` toward the visible centroid. `ResizeObserver` + full cleanup (cancel RAF, disconnect observer, dispose+remove renderer).
- [x] **Step 5 — render-path switch** (`RoundView.tsx`): `has3D(snapshot)` (timeline frame 0 carries non-empty `points`) selects `<Race3D>` (lazy-loaded behind `Suspense` so three.js is a separate on-demand chunk), else the existing 2D canvas. Course-fetch failure inside `Race3D` falls back to a `race-3d-error` notice. Shared timing via `getVirtualTime`/`virtualTimeFor` extracted from `fractionsFor`.
- [x] **Step 6 — verify build + tests**: `npm run build` green (main bundle 217KB, Race3D split to a 505KB on-demand chunk), `npm test` 43/43 green. Commit: `feat(web): Race3D Three.js renderer with 2D fallback`.

## Task 5: Browser smoke test (pre-flip, local)
**Files:** none (verification)

- [x] Run the stack locally (`docker compose -f deploy/docker-compose.yml up --build`) OR temporarily point a dev build at a course by visiting with a query that forces a 3D course in dev. Using the chrome-devtools MCP, load the local app, force/await a RACING round on a 3D course, and confirm: marbles descend the visible course, no console errors, SETTLED holds the final frame. Capture a screenshot.
- [x] If issues, fix in Task 4 and re-verify. No commit (verification only) unless fixes are needed.

## Task 6: Flip production to `vertical@v1` + deploy
**Files:** Modify `internal/live/orchestrator.go`

- [x] **Step 1 — failing/guard test**: in `internal/live`, assert `DefaultDescriptor()` returns `TrackID=="vertical"`, `TrackVersion=="v1"`, `MarbleCount==8`, and `len(Forms)==8`, and that `sim.LookupCourse(desc.TrackID, desc.TrackVersion, desc.MarbleCount)` resolves (the course is registered).
- [x] **Step 2 — implement the flip**: change `DefaultDescriptor` in `orchestrator.go`:

```go
// DefaultDescriptor builds an 8-marble vertical@v1 marble-run with random
// per-marble form. The track is the only line to change to swap courses; the
// money/markets/settle layers are descriptor-agnostic.
func DefaultDescriptor() sim.RaceDescriptor {
	const n = 8
	forms := make([]int, n)
	for i := range forms {
		forms[i] = rand.IntN(5) - 2 // [-2, 2]
	}
	return sim.RaceDescriptor{TrackID: "vertical", TrackVersion: "v1", MarbleCount: n, Forms: forms}
}
```

- [x] **Step 3 — full green**: `go test -race ./...`, `make wasm-verify`, `cd web && npm test && npm run build` all pass (the money/settle suites must stay green — they consume Finish/Checkpoints, not the track).
- [x] **Step 4 — deploy** to Castle (rsync + `docker compose -f deploy/docker-compose.castle.yml up -d --build`).
- [x] **Step 5 — browser smoke on prod** (chrome-devtools MCP): `https://marbles.troyanenko.com` shows a 3D `vertical@v1` race; `/api/state` reports `track: vertical v1`; `/api/course?track=vertical&version=v1&n=8` returns geometry; provably-fair verify still passes at SETTLED. Screenshot as proof.
- [x] **Step 6 — commit + mark plan complete**: `feat(live): flip production to the vertical@v1 3D course`.

---

**Exit:** Production renders the deterministic 3D marble-run; the oval path remains as a tested fallback. Sub-project 4 layers on the art direction (Polish/sci-fi materials, decals, emblem), particle/post-processing effects, screen-shake, slow-mo finish, and audio — consuming the `Events` channel SP1 already emits.

---

## Completion notes (2026-05-21)

SP3 shipped to `https://marbles.troyanenko.com` on vertical@v1. The flip ended up
richer than the plan's "one-spot `DefaultDescriptor` change", because smoke
testing surfaced three real bugs that had to be fixed for the renderer to be
watchable. All fixes preserve provably-fair guarantees (physics/RNG/Finish/
Checkpoints untouched; native==wasm re-verified for both courses).

- **Env-driven flip instead of hardcoding.** `DefaultDescriptor` now reads
  `MARBLE_TRACK`/`MARBLE_VERSION` (default oval@v1; unregistered → safe oval
  fallback) and `MARBLE_ODDS_N` (default 1200). Castle prod sets `vertical/v1`
  + `ODDS_N=1200` in `deploy/docker-compose.castle.yml`. Callers unified onto
  `sim.SimulateAny`.
- **Bug: marbles fell into the void at SETTLED.** Finished marbles kept
  integrating under gravity off the course end (y~-365); the chase camera
  followed into black. Freeze each finisher's render position at the line
  (physics untouched). — `fix(sim): freeze finished marbles at the line`.
- **Bug: marbles teleported to the finish.** Server compresses the ~18.5s
  timeline into the 12s RACING window; client played 1:1. Expose `race_ms` and
  scale playback by it (`scaledVirtualTime`). — `fix(web): scale 3D playback by
  race_ms`.
- **Bug: every 3D marble rendered grey/white.** three.js `Color.setStyle`
  parses only the comma form of `hsl()`; the space-separated string
  `marbleColor()` returns silently fell back to white. Build the 3D colour
  numerically via `setHSL(h,s,l,SRGBColorSpace)` (matches the 2D board), with a
  regression test pinning the trap; emissive-dominant material + softened key
  light so the hue reads through the translucent funnel walls. — `fix(web):
  render 3D marbles in identity colour`.
- **Perf:** the 3D sim is ~1000x heavier per Monte-Carlo sample than the oval,
  so odds pricing was fanned across CPU cores (bit-identical to the serial
  loop). 1200 samples price in ~8s on Castle's 12 cores, inside the 30s window.
  — `perf(odds): fan Monte-Carlo simulation across CPU cores`.

**Prod verification (browser, chrome-devtools MCP):** full descent animates in
distinct per-marble colours; SETTLED/ARCHIVED rests the marbles at the finish
ring (no void); `/api/state` reports `vertical@v1` + `race_ms=12000` with 26
markets priced inside the betting window; the in-browser WASM verifier passed
on a live round (round-4: sha256(seed)==commit, re-simulated finish
`[7,1,4,6,3,2,8,5]` and all checkpoint rankings matched).
