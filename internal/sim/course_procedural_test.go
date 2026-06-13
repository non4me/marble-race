package sim

import (
	"math"
	"sort"
	"testing"
)

// vertical@v3 is assembled fresh per seed, so its tests are PROPERTY tests over
// many seeds rather than checks on one fixed layout: every seed must yield a
// well-formed, finishable, dramatic race. The byte-for-byte determinism of a
// single seed is pinned separately by the golden + wasm-verify harness.

// TestVerticalV3WellFormed checks the structural invariants every assembled v3
// course must satisfy, across many seeds: the right number of distinct spawns,
// strictly increasing gate thresholds in (0,1], a positive-length centerline,
// and only finite collider geometry (no NaN/Inf leaking from the assembler).
func TestVerticalV3WellFormed(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(40) {
		course := verticalV3(n, NewRNG(seed))

		if len(course.Spawns) != n {
			t.Fatalf("seed %x: got %d spawns, want %d", seed.ServerSeed[:3], len(course.Spawns), n)
		}
		for i := 0; i < n; i++ {
			for j := i + 1; j < n; j++ {
				if course.Spawns[i].Sub(course.Spawns[j]).LenSq() < 1e-9 {
					t.Errorf("seed %x: spawns %d and %d coincide", seed.ServerSeed[:3], i, j)
				}
			}
			if !finiteVec(course.Spawns[i]) {
				t.Errorf("seed %x: spawn %d not finite: %+v", seed.ServerSeed[:3], i, course.Spawns[i])
			}
		}

		if len(course.Gates) == 0 {
			t.Fatalf("seed %x: no gates", seed.ServerSeed[:3])
		}
		prev := 0.0
		for k, g := range course.Gates {
			if g <= prev || g > 1.0 {
				t.Errorf("seed %x: gate %d = %.3f not strictly increasing within (0,1]", seed.ServerSeed[:3], k, g)
			}
			prev = g
		}

		if course.Centerline.Length() <= 0 {
			t.Errorf("seed %x: centerline length %.3f not positive", seed.ServerSeed[:3], course.Centerline.Length())
		}

		for ci, c := range course.Colliders {
			if !colliderFinite(c) {
				t.Errorf("seed %x: collider %d (%T) has non-finite geometry", seed.ServerSeed[:3], ci, c)
			}
		}
	}
}

// TestVerticalV3FairnessAndDrama is the v3 analogue of the v1/v2 fairness tests,
// over a wider duration band (v3 descends a longer, seed-built track): every
// seed must finish naturally (no marble left stranded by the geometry), the race
// must stay within a watchable span, and the early leader must frequently lose
// (the procedural obstacles actually decide the outcome).
func TestVerticalV3FairnessAndDrama(t *testing.T) {
	const (
		nSeeds   = 60
		nMarbles = 8
		guardT   = 119.0 // below the 120s SimulateCourse guard => finished naturally
		minT     = 10.0  // even the fastest seed-drawn layout isn't over in a blink
		medMaxT  = 50.0  // the MEDIAN race stays watchable (a rare straggler tail may run longer)
	)
	desc := RaceDescriptor{
		TrackID:      "vertical",
		TrackVersion: "v3",
		MarbleCount:  nMarbles,
		Forms:        equalForms(nMarbles),
	}

	completed := 0
	leadChanges := 0
	winners := map[int]bool{}
	times := make([]float64, 0, nSeeds)

	for _, seed := range verticalSeeds(nSeeds) {
		out, err := SimulateCourse(desc, seed)
		if err != nil {
			t.Fatalf("SimulateCourse: %v", err)
		}
		if len(out.Timeline) == 0 {
			t.Fatal("empty timeline")
		}
		lastT := out.Timeline[len(out.Timeline)-1].T
		times = append(times, lastT)
		if lastT < guardT {
			completed++
		}
		if out.Finish[0] != out.Checkpoints[0][0] {
			leadChanges++
		}
		winners[int(out.Finish[0])] = true
	}
	sort.Float64s(times)
	minSeen, medSeen, maxSeen := times[0], times[nSeeds/2], times[nSeeds-1]

	// Every seed must finish before the guard — the dynamic nodes (mines never
	// remove floor; barriers retract every cycle) must not strand a marble.
	if completed != nSeeds {
		t.Errorf("only %d/%d seeds finished before the guard; the procedural geometry strands marbles", completed, nSeeds)
	}
	if minSeen < minT {
		t.Errorf("fastest race %.1fs below the minimum watchable %.1fs", minSeen, minT)
	}
	if medSeen > medMaxT {
		t.Errorf("median race %.1fs exceeds the watchable target %.1fs", medSeen, medMaxT)
	}
	if leadChanges < 12 {
		t.Errorf("only %d/%d seeds had a lead change; the procedural course is too much of a drag race", leadChanges, nSeeds)
	}
	if len(winners) < 5 {
		t.Errorf("only %d distinct winners across %d seeds; the layout favours a fixed slot", len(winners), nSeeds)
	}
	t.Logf("completed=%d/%d leadChanges=%d distinctWinners=%d duration min/med/max=%.1f/%.1f/%.1fs",
		completed, nSeeds, leadChanges, len(winners), minSeen, medSeen, maxSeen)
}

// TestVerticalV3NoStall is the dedicated guard for SP6's core invariant —
// "stall-free procedural": NO seed may strand a marble. It sweeps a wide seed
// band (far past the 60 the drama test samples) and asserts every race finishes
// before the 120 s SimulateCourse guard. This band deliberately includes the
// seeds (idx 221, 240) where a narrower-than-lane drop once wedged a marble at a
// turn→drop junction; the 60-seed drama test never reached them, so this test
// exists so that class of seam stall can never regress unseen. It also reports
// the duration spread that sizes MARBLE_RACING_SEC. Skipped under -short.
func TestVerticalV3NoStall(t *testing.T) {
	if testing.Short() {
		t.Skip("wide seed sweep; run without -short")
	}
	const (
		nSeeds   = 300
		nMarbles = 8
		guardT   = 119.0 // below the 120 s guard => finished naturally, not stranded
	)
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v3", MarbleCount: nMarbles, Forms: equalForms(nMarbles)}

	durs := make([]float64, 0, nSeeds)
	var stalled []int
	for i, seed := range verticalSeeds(nSeeds) {
		out, err := SimulateCourse(desc, seed)
		if err != nil {
			t.Fatalf("seed %d: %v", i, err)
		}
		d := out.Timeline[len(out.Timeline)-1].T
		durs = append(durs, d)
		if d >= guardT {
			stalled = append(stalled, i)
		}
	}
	if len(stalled) > 0 {
		t.Errorf("%d/%d seeds hit the ~120s guard (a stranded marble): %v", len(stalled), nSeeds, stalled)
	}
	sort.Float64s(durs)
	pct := func(p float64) float64 { return durs[int(p*float64(len(durs)-1))] }
	t.Logf("no-stall over %d seeds: min=%.1f p50=%.1f p90=%.1f p99=%.1f max=%.1f",
		nSeeds, durs[0], pct(0.5), pct(0.9), pct(0.99), durs[nSeeds-1])
}

// --- finiteness helpers ---

func finite(f float64) bool { return !math.IsNaN(f) && !math.IsInf(f, 0) }

func finiteVec(v Vec3) bool { return finite(v.X) && finite(v.Y) && finite(v.Z) }

// colliderFinite reports whether a collider's defining points/dimensions are all
// finite, catching any NaN/Inf the procedural assembler might emit.
func colliderFinite(c Collider) bool {
	switch t := c.(type) {
	case Plane:
		return finiteVec(t.N) && finite(t.D)
	case Sphere:
		return finiteVec(t.C0) && finite(t.R0)
	case Capsule:
		return finiteVec(t.A) && finiteVec(t.B) && finite(t.R0)
	case Tube:
		return finiteVec(t.A) && finiteVec(t.B) && finite(t.R0)
	case Box:
		return finiteVec(t.Center) && finiteVec(t.Half) &&
			finiteVec(t.Axes[0]) && finiteVec(t.Axes[1]) && finiteVec(t.Axes[2])
	default:
		return true
	}
}
