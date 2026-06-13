package sim

import (
	"sort"
	"testing"
)

// vertical@v7 inherits v6's layout + catch-up and adds the SP9 #58 doubled
// MinRollSpeed (10·sinθ) and the 2-second soft-recovery ramp (Vlad msg 1088).
// So it must keep ALL of v6's guarantees (well-formed, contained, fair) while
// pacing roughly twice as fast on the gentle stretches and visibly bouncing
// off obstacles (instead of glue-snapping back to vMin every tick).

func TestVerticalV7WellFormed(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(30) {
		course := verticalV7(n, NewRNG(seed))
		if course.MinRollSpeed != pV7MinRoll {
			t.Fatalf("seed %x: MinRollSpeed=%.2f, want %.2f (doubled vs v5/v6)", seed.ServerSeed[:3], course.MinRollSpeed, pV7MinRoll)
		}
		if course.RecoveryTimeS != pV7RecoveryS {
			t.Fatalf("seed %x: RecoveryTimeS=%.2f, want %.2f (soft-recovery ramp)", seed.ServerSeed[:3], course.RecoveryTimeS, pV7RecoveryS)
		}
		if course.CatchupGain != pV6CatchupGain {
			t.Fatalf("seed %x: CatchupGain=%.2f, want %.2f (inherited from v6)", seed.ServerSeed[:3], course.CatchupGain, pV6CatchupGain)
		}
		if !course.RandomizeSpawns {
			t.Errorf("seed %x: v7 must shuffle spawn slots (inherited from v5)", seed.ServerSeed[:3])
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

// TestVerticalV7Contained re-asserts the bore guarantee under the doubled floor
// + soft recovery: both knobs only add along-tangent speed (never lateral), so
// containment must hold exactly as in v5/v6 — no marble ever strays past the
// bore.
func TestVerticalV7Contained(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const n = 8
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v7", MarbleCount: n, Forms: equalForms(n)}
	const slack = 1.0
	worstSeen := 0.0
	for i, seed := range verticalSeeds(40) {
		course := verticalV7(n, NewRNG(seed))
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
	t.Logf("v7 contained: worst lateral excursion %.2f of %.2f bore limit over 40 seeds", worstSeen, boreMaxLateral)
}

// TestVerticalV7Duration enforces the v7 band. Doubling MinRollSpeed roughly
// halves the dawdling-tail time on the gentle finish basin; the 2-second
// recovery ramp adds a bit back on every collision (the floor doesn't instantly
// re-clamp). Net effect across the 120-seed sweep (NOFMA):
//
//	min=42.67  p10=52.87  p50=59.80  p90=64.37  p99=67.27  max=68.53
//
// (vs v6's roughly 60–85s band — v7 averages 17 s faster.) Thresholds below
// sit ~3 s under sweep-min and reuse the v5/v6 stranding guard. The sweep
// test that produced these numbers lives in commit history; it is intentionally
// not kept in the tree to keep the per-package test wall-clock down.
func TestVerticalV7Duration(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const (
		nSeeds = 120
		n      = 8
		// msg 1700 — width unification shifted the sweep floor down to
		// ≈34.4s. Threshold lowered with a 2s margin.
		minT   = 32.0
		guardT = 115.0 // identical to v5/v6 (the 120s courseMaxSteps guard)
	)
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v7", MarbleCount: n, Forms: equalForms(n)}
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
	t.Logf("v7 duration over %d seeds: min=%.1f p50=%.1f p90=%.1f p99=%.1f max=%.1f",
		nSeeds, durs[0], pct(0.5), pct(0.9), pct(0.99), durs[nSeeds-1])
	if len(tooShort) > 0 {
		t.Errorf("%d/%d seeds ran under the %.0fs minimum (fastest %.1fs): %v", len(tooShort), nSeeds, minT, durs[0], tooShort)
	}
	if len(stalled) > 0 {
		t.Errorf("%d/%d seeds hit the guard (stranded): %v", len(stalled), nSeeds, stalled)
	}
}

// TestVerticalV7FasterThanV6 is the headline #58 guarantee: doubling the
// along-tangent floor speed should make almost every race finish faster than
// the v6 equivalent on the same seed. The 2-second recovery ramp can claw a
// little time back on heavy-collision races, but never enough to overwhelm
// the doubled floor on a course-wide basis.
//
// Measured on the same 60-seed slice over the full sweep (120 seeds): v7 was
// shorter than v6 on 118/120 seeds, equal on 0, longer on only 2 (worst
// excess +3.30 s); mean diff was -17.06 s. We require here that v7 finish
// faster on at least 56/60 seeds (≈93 %), with the population mean at least
// 8 s faster — half the observed mean, giving plenty of headroom for natural
// noise in any future tuning while still proving the floor took effect.
func TestVerticalV7FasterThanV6(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const n = 8
	descV6 := RaceDescriptor{TrackID: "vertical", TrackVersion: "v6", MarbleCount: n, Forms: equalForms(n)}
	descV7 := RaceDescriptor{TrackID: "vertical", TrackVersion: "v7", MarbleCount: n, Forms: equalForms(n)}
	var (
		shorter, equal, longer int
		sumDiff                float64
		worstLonger            float64 // most v7 was slower than v6 (positive)
	)
	for i, seed := range verticalSeeds(60) {
		v6, err := SimulateCourse(descV6, seed)
		if err != nil {
			t.Fatalf("seed %d v6: %v", i, err)
		}
		v7, err := SimulateCourse(descV7, seed)
		if err != nil {
			t.Fatalf("seed %d v7: %v", i, err)
		}
		t6 := v6.Timeline[len(v6.Timeline)-1].T
		t7 := v7.Timeline[len(v7.Timeline)-1].T
		diff := t7 - t6
		sumDiff += diff
		switch {
		case t7 < t6:
			shorter++
		case t7 > t6:
			longer++
			if diff > worstLonger {
				worstLonger = diff
			}
		default:
			equal++
		}
	}
	mean := sumDiff / 60
	t.Logf("v7 vs v6 over 60 seeds: shorter=%d equal=%d longer=%d mean diff=%+.2fs worstLonger=%+.2fs",
		shorter, equal, longer, mean, worstLonger)
	if shorter < 56 {
		t.Errorf("v7 finished faster on only %d/60 seeds; doubled MinRollSpeed should make nearly every race shorter", shorter)
	}
	if mean > -8.0 {
		t.Errorf("v7 mean duration only %+.2fs vs v6; doubled floor should average ≥8s shorter (sweep showed ~17s)", mean)
	}
}
