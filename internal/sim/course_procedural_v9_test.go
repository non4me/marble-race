package sim

import (
	"reflect"
	"sort"
	"testing"
)

// vertical@v9 inherits ALL of v8's track geometry, spawns, physics, and
// catch-up — its only diff is that PopBarrier dynamics are dropped. The
// tests below check: (a) all v8/v7 well-formed invariants still hold, (b)
// no PopBarriers remain in v9 dynamics for any seed, (c) every non-
// PopBarrier dynamic from the same seed's v8 course is preserved (same
// order, same value), (d) determinism across rebuilds, (e) containment of
// the bored tube, (f) duration stays within a sane band.

func TestVerticalV9WellFormed(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(30) {
		course := verticalV9(n, NewRNG(seed))
		if course.MinRollSpeed != pV7MinRoll {
			t.Fatalf("seed %x: MinRollSpeed=%.2f, want %.2f (inherited from v7 via v8)", seed.ServerSeed[:3], course.MinRollSpeed, pV7MinRoll)
		}
		if course.RecoveryTimeS != pV7RecoveryS {
			t.Fatalf("seed %x: RecoveryTimeS=%.2f, want %.2f (inherited from v7 via v8)", seed.ServerSeed[:3], course.RecoveryTimeS, pV7RecoveryS)
		}
		if course.CatchupGain != pV6CatchupGain {
			t.Fatalf("seed %x: CatchupGain=%.2f, want %.2f (inherited from v6 via v7/v8)", seed.ServerSeed[:3], course.CatchupGain, pV6CatchupGain)
		}
		if !course.RandomizeSpawns {
			t.Errorf("seed %x: v9 must shuffle spawn slots (inherited from v5/v8)", seed.ServerSeed[:3])
		}
		if len(course.Spawns) != n {
			t.Fatalf("seed %x: want %d spawns, got %d", seed.ServerSeed[:3], n, len(course.Spawns))
		}
		prev := 0.0
		for k, g := range course.Gates {
			if g <= prev || g > 1.0 {
				t.Errorf("seed %x: gate %d = %.3f not strictly increasing within (0,1]", seed.ServerSeed[:3], k, g)
			}
			prev = g
		}
		tubes := 0
		for ci, c := range course.Colliders {
			if !colliderFinite(c) {
				t.Errorf("seed %x: collider %d (%T) has non-finite geometry", seed.ServerSeed[:3], ci, c)
			}
			if _, ok := c.(Tube); ok {
				tubes++
			}
		}
		if tubes < pV5Nodes {
			t.Errorf("seed %x: only %d tube segments; the track is not fully bored", seed.ServerSeed[:3], tubes)
		}
	}
}

// TestVerticalV9NoPopBarriers is the headline #127 guarantee: across many
// seeds, v9 must contain ZERO PopBarrier dynamics. v8 with the same seed
// can (and usually does) contain several; v9 must strip them all.
func TestVerticalV9NoPopBarriers(t *testing.T) {
	const n = 8
	sawAny := false
	for _, seed := range verticalSeeds(80) {
		v9 := verticalV9(n, NewRNG(seed))
		for di, d := range v9.Dynamics {
			if _, ok := d.(PopBarrier); ok {
				t.Errorf("seed %x: v9 still contains PopBarrier at dynamic %d", seed.ServerSeed[:3], di)
			}
		}
		// Cross-check that v8 actually had at least one barrier across the
		// sample — otherwise the test above is vacuous.
		v8 := verticalV8(n, NewRNG(seed))
		for _, d := range v8.Dynamics {
			if _, ok := d.(PopBarrier); ok {
				sawAny = true
				break
			}
		}
	}
	if !sawAny {
		t.Fatalf("v8 sample contained zero PopBarriers across 80 seeds — strip test is vacuous, check generator")
	}
}

// TestVerticalV9DynamicsAreV8MinusBarriers confirms that the only diff from
// v8 is the dropped barriers — every non-PopBarrier dynamic must survive in
// the same order with the same value.
func TestVerticalV9DynamicsAreV8MinusBarriers(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(40) {
		v8 := verticalV8(n, NewRNG(seed))
		v9 := verticalV9(n, NewRNG(seed))

		want := make([]DynamicCollider, 0, len(v8.Dynamics))
		for _, d := range v8.Dynamics {
			if _, ok := d.(PopBarrier); ok {
				continue
			}
			want = append(want, d)
		}
		if len(v9.Dynamics) != len(want) {
			t.Fatalf("seed %x: v9 has %d dynamics, v8-minus-barriers has %d",
				seed.ServerSeed[:3], len(v9.Dynamics), len(want))
		}
		// Some dynamic types (e.g. Seesaw) are stored as pointers so a
		// fresh build yields a new pointer per entry — interface == would
		// only return true if both call paths returned the same pointer.
		// Compare by value via reflect.DeepEqual instead.
		for i := range want {
			if !reflect.DeepEqual(v9.Dynamics[i], want[i]) {
				t.Errorf("seed %x: dynamic %d diverged: v9=%v want=%v",
					seed.ServerSeed[:3], i, v9.Dynamics[i], want[i])
			}
		}
	}
}

// TestVerticalV9Determinism: re-building the same seed must give byte-
// identical dynamics and spawns. Provably-fair invariant: a revealed seed
// must reproduce exactly, every time, on both native and wasm.
func TestVerticalV9Determinism(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(20) {
		a := verticalV9(n, NewRNG(seed))
		b := verticalV9(n, NewRNG(seed))
		if len(a.Spawns) != len(b.Spawns) || len(a.Dynamics) != len(b.Dynamics) {
			t.Fatalf("seed %x: shape diverged across rebuilds (spawns %d/%d, dyn %d/%d)",
				seed.ServerSeed[:3], len(a.Spawns), len(b.Spawns), len(a.Dynamics), len(b.Dynamics))
		}
		for i := range a.Spawns {
			if a.Spawns[i] != b.Spawns[i] {
				t.Fatalf("seed %x: spawn %d diverged: %v vs %v",
					seed.ServerSeed[:3], i, a.Spawns[i], b.Spawns[i])
			}
		}
		for i := range a.Dynamics {
			// Pointer-backed dynamics (Seesaw) compare unequal across builds
			// even when their state is identical — use reflect.DeepEqual.
			if !reflect.DeepEqual(a.Dynamics[i], b.Dynamics[i]) {
				t.Fatalf("seed %x: dynamic %d diverged: %v vs %v",
					seed.ServerSeed[:3], i, a.Dynamics[i], b.Dynamics[i])
			}
		}
	}
}

// TestVerticalV9Contained re-asserts the bore guarantee — removing the
// pop-up barriers only widens the safe corridor; containment must hold.
func TestVerticalV9Contained(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const n = 8
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v9", MarbleCount: n, Forms: equalForms(n)}
	const slack = 1.0
	worstSeen := 0.0
	for i, seed := range verticalSeeds(40) {
		course := verticalV9(n, NewRNG(seed))
		out, err := SimulateCourse(desc, seed)
		if err != nil {
			t.Fatalf("seed %d: %v", i, err)
		}
		for fi, f := range out.Timeline {
			for mi, pt := range f.Points {
				d := nearestCenterlineDist(course.Centerline, Vec3{pt[0], pt[1], pt[2]})
				if d > worstSeen {
					worstSeen = d
				}
				if d > boreMaxLateral+slack {
					t.Fatalf("seed %d: marble %d escaped the tube at frame %d (t=%.1f): %.2f off centerline (bore allows %.2f)",
						i, mi, fi, f.T, d, boreMaxLateral)
				}
			}
		}
	}
	t.Logf("v9 contained: worst lateral excursion %.2f of %.2f bore limit over 40 seeds", worstSeen, boreMaxLateral)
}

// TestVerticalV9Duration: stripping barriers slightly speeds the race up
// (no deflection delays), but it must stay within a sane band — neither
// faster than minT nor stalled past guardT. Widen the slack vs v8 a touch
// since the same seed can run shorter with barriers gone.
func TestVerticalV9Duration(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const (
		nSeeds = 120
		n      = 8
		minT   = 30.0  // 8s below v8's 38s floor: stripping barriers can let leaders coast through faster
		guardT = 115.0 // same 120s courseMaxSteps guard as v8
	)
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v9", MarbleCount: n, Forms: equalForms(n)}
	durs := make([]float64, 0, nSeeds)
	var tooShort, stalled []int
	for i, seed := range verticalSeeds(nSeeds) {
		out, err := SimulateCourse(desc, seed)
		if err != nil {
			t.Fatalf("seed %d: %v", i, err)
		}
		d := out.Timeline[len(out.Timeline)-1].T
		durs = append(durs, d)
		if d < minT {
			tooShort = append(tooShort, i)
		}
		if d >= guardT {
			stalled = append(stalled, i)
		}
	}
	sort.Float64s(durs)
	pct := func(p float64) float64 { return durs[int(p*float64(len(durs)-1))] }
	t.Logf("v9 duration over %d seeds: min=%.1f p50=%.1f p90=%.1f p99=%.1f max=%.1f",
		nSeeds, durs[0], pct(0.5), pct(0.9), pct(0.99), durs[nSeeds-1])
	if len(tooShort) > 0 {
		t.Errorf("%d/%d seeds ran under the %.0fs minimum (fastest %.1fs): %v", len(tooShort), nSeeds, minT, durs[0], tooShort)
	}
	if len(stalled) > 0 {
		t.Errorf("%d/%d seeds hit the guard (stranded): %v", len(stalled), nSeeds, stalled)
	}
}
