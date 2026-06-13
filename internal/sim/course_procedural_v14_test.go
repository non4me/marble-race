package sim

import (
	"math"
	"sort"
	"testing"
)

// vertical@v14 = v13 + a cross-track "connector" chess-piece obstacle (Vlad msg
// 1994/1999). v13 was obstacle-free; v14 adds one GUARANTEED connector after the
// opening drop plus seed-placed ones in the middle run. Tests mirror v13/v12
// fairness coverage and add a connector-presence invariant; the containment and
// duration sweeps must still finish every field with the new obstacle in play.

// TestVerticalV14HasConnector locks the defining feature: every round carries at
// least one ConnectorChessPiece (the guaranteed post-drop one), the piece sphere
// is a sane size, and its sweep leaves a gap to each wall (it can never fully
// block the lane — a fairness must, or a pack could be dammed).
func TestVerticalV14HasConnector(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(20) {
		c := verticalV14(n, NewRNG(seed))
		conns := 0
		for _, d := range c.Dynamics {
			p, ok := d.(ConnectorChessPiece)
			if !ok {
				continue
			}
			conns++
			if p.PieceR <= 0 || p.Period <= 0 {
				t.Errorf("seed %x: connector non-positive PieceR=%.2f or Period=%.2f", seed.ServerSeed[:3], p.PieceR, p.Period)
			}
			if p.Amp+p.PieceR > pWidth*0.5 {
				t.Errorf("seed %x: connector sweep reaches a wall (Amp=%.2f + R=%.2f > halfWidth=%.2f) — lane could be fully blocked",
					seed.ServerSeed[:3], p.Amp, p.PieceR, pWidth*0.5)
			}
		}
		if conns < 1 {
			t.Errorf("seed %x: v14 must place ≥1 connector obstacle, got %d", seed.ServerSeed[:3], conns)
		}
	}
}

// TestVerticalV14WellFormed: inherited physics knobs + strictly increasing gates +
// finite colliders (same shape as v13/v12).
func TestVerticalV14WellFormed(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(30) {
		course := verticalV14(n, NewRNG(seed))
		if course.MinRollSpeed != pV7MinRoll {
			t.Fatalf("seed %x: MinRollSpeed=%.2f, want %.2f", seed.ServerSeed[:3], course.MinRollSpeed, pV7MinRoll)
		}
		if course.RecoveryTimeS != pV7RecoveryS {
			t.Fatalf("seed %x: RecoveryTimeS=%.2f, want %.2f", seed.ServerSeed[:3], course.RecoveryTimeS, pV7RecoveryS)
		}
		if course.CatchupGain != pV6CatchupGain {
			t.Fatalf("seed %x: CatchupGain=%.2f, want %.2f", seed.ServerSeed[:3], course.CatchupGain, pV6CatchupGain)
		}
		if !course.RandomizeSpawns {
			t.Errorf("seed %x: v14 must shuffle spawn slots", seed.ServerSeed[:3])
		}
		prev := 0.0
		for k, g := range course.Gates {
			if g <= prev || g > 1.0 {
				t.Errorf("seed %x: gate %d = %.3f not strictly increasing within (0,1]", seed.ServerSeed[:3], k, g)
			}
			prev = g
		}
		for ci, c := range course.Colliders {
			if !colliderFinite(c) {
				t.Errorf("seed %x: collider %d (%T) non-finite", seed.ServerSeed[:3], ci, c)
			}
		}
	}
}

// TestVerticalV14Contained: with the connector nudging marbles laterally, the
// field must still stay inside the bore envelope. A bit more slack than v12 to
// absorb obstacle bumps; the worst excursion is logged so drift is visible.
func TestVerticalV14Contained(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const n = 8
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v14", MarbleCount: n, Forms: equalForms(n)}
	const slack = 1.5
	const v14MaxR = 10.3
	limit := math.Max(v14MaxR, boreMaxLateral) + slack
	worstSeen := 0.0
	for i, seed := range verticalSeeds(40) {
		course := verticalV14(n, NewRNG(seed))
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
				if d > limit {
					t.Fatalf("seed %d: marble %d escaped at frame %d (t=%.1f): %.2f off centerline (limit %.2f)",
						i, mi, fi, f.T, d, limit)
				}
			}
		}
	}
	t.Logf("v14 contained: worst lateral excursion %.2f of %.2f limit over 40 seeds", worstSeen, limit)
}

// TestVerticalV14Duration: the field must still finish — no stall at the guard —
// with the obstacle in play. The connector can briefly slow a pack, so the floor
// is relaxed vs v12 while the stall guard is unchanged.
func TestVerticalV14Duration(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const (
		nSeeds = 120
		n      = 8
		minT   = 20.0
		guardT = 115.0
	)
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v14", MarbleCount: n, Forms: equalForms(n)}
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
	t.Logf("v14 duration over %d seeds: min=%.1f p50=%.1f p90=%.1f p99=%.1f max=%.1f",
		nSeeds, durs[0], pct(0.5), pct(0.9), pct(0.99), durs[nSeeds-1])
	if len(tooShort) > 0 {
		t.Errorf("%d/%d seeds under the %.0fs min (fastest %.1fs): %v", len(tooShort), nSeeds, minT, durs[0], tooShort)
	}
	if len(stalled) > 0 {
		t.Errorf("%d/%d seeds hit the guard (stranded): %v", len(stalled), nSeeds, stalled)
	}
}
