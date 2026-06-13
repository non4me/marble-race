package sim

import (
	"math"
	"sort"
	"testing"
)

// vertical@v10 is v9 prepended with hornStart() — six widening floor facets
// [19, 17, 15, 13, 11, 9] under pDropSlope, so every spawn slot lands cleanly
// inside the walls AND the containment bore at t=0 (SP9 #138, Vlad msg 1452:
// «У всех шаров должны быть одинаковые стартовые возможности»). Tests below:
//
//   - V10WellFormed: same gates/floor/recovery/catch-up/randomized-spawns as
//     v9, plus 6 extra tube segments (one per horn facet).
//   - V10Contained: 40-seed bore-escape sweep using the v10-specific lateral
//     limit (horn facet 1 is 19u wide → walls ±9.5 → marbles can legitimately
//     sit further off centerline than boreMaxLateral).
//   - V10Duration: 120-seed band — v10's horn is short (~21u along the
//     dirAt(pDropSlope) ray, ~16.4u of Y descent) vs the ~250u total course,
//     so duration tracks v9 ±a couple seconds.
//   - V10SpawnInsideBore: THE fairness assertion — for every Fisher-Yates
//     permutation v10 might produce (40 seeds), assert every spawn position
//     has its marble surface inside both the walls AND the bore. This is the
//     exact regression that v10 was created to fix; v9 fails it on the edge
//     slots.

func TestVerticalV10WellFormed(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(30) {
		course := verticalV10(n, NewRNG(seed))
		if course.MinRollSpeed != pV7MinRoll {
			t.Fatalf("seed %x: MinRollSpeed=%.2f, want %.2f (inherited from v7)", seed.ServerSeed[:3], course.MinRollSpeed, pV7MinRoll)
		}
		if course.RecoveryTimeS != pV7RecoveryS {
			t.Fatalf("seed %x: RecoveryTimeS=%.2f, want %.2f (inherited from v7)", seed.ServerSeed[:3], course.RecoveryTimeS, pV7RecoveryS)
		}
		if course.CatchupGain != pV6CatchupGain {
			t.Fatalf("seed %x: CatchupGain=%.2f, want %.2f (inherited from v6)", seed.ServerSeed[:3], course.CatchupGain, pV6CatchupGain)
		}
		if !course.RandomizeSpawns {
			t.Errorf("seed %x: v10 must shuffle spawn slots (inherited from v5)", seed.ServerSeed[:3])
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
		// 6 horn facets + v9's pV5Nodes middle run + drop()/seesaw()/funnel()
		// extras; floor by pV5Nodes+6 keeps the assertion stable against tuning
		// of the middle palette while still proving the horn segments wrapped.
		if tubes < pV5Nodes+6 {
			t.Errorf("seed %x: only %d tube segments; horn (6) + v9 layout should produce ≥%d", seed.ServerSeed[:3], tubes, pV5Nodes+6)
		}
	}
}

// TestVerticalV10Contained sweeps 40 seeds and asserts no marble ever escapes
// the bore. The horn is wider than the rest of the course (facet 1 R=10.3 vs
// boreMaxLateral 7.1), so the threshold is the per-version max bore + the
// standard slack (1.0), not boreMaxLateral.
func TestVerticalV10Contained(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const n = 8
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v10", MarbleCount: n, Forms: equalForms(n)}
	const slack = 1.0
	// Horn facet 1 is the widest floor in the course (W=19 → R=10.3); after
	// that v10 collapses to the same envelope as v9 (max R = boreMaxLateral
	// 7.1). A marble can legitimately sit up to 10.3 off centerline in the
	// horn region; we use max(horn R, boreMaxLateral) + slack as the limit.
	const v10MaxR = 10.3
	limit := math.Max(v10MaxR, boreMaxLateral) + slack
	worstSeen := 0.0
	for i, seed := range verticalSeeds(40) {
		course := verticalV10(n, NewRNG(seed))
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
					t.Fatalf("seed %d: marble %d escaped the tube at frame %d (t=%.1f): %.2f off centerline (limit %.2f)",
						i, mi, fi, f.T, d, limit)
				}
			}
		}
	}
	t.Logf("v10 contained: worst lateral excursion %.2f of %.2f limit over 40 seeds", worstSeen, limit)
}

// TestVerticalV10Duration mirrors v7/v9: 120-seed sweep, min/p50/p90/p99/max
// bounds. v10 adds ~16 units of Y descent above v9's start (six horn facets
// × pFacet 3.5 × |dirAt(pDropSlope).Y| ≈ 16.4u), so durations creep up by a
// fraction of a second — well within v9's existing 40–115s band.
func TestVerticalV10Duration(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const (
		nSeeds = 120
		n      = 8
		minT   = 40.0
		guardT = 115.0
	)
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v10", MarbleCount: n, Forms: equalForms(n)}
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
	t.Logf("v10 duration over %d seeds: min=%.1f p50=%.1f p90=%.1f p99=%.1f max=%.1f",
		nSeeds, durs[0], pct(0.5), pct(0.9), pct(0.99), durs[nSeeds-1])
	if len(tooShort) > 0 {
		t.Errorf("%d/%d seeds ran under the %.0fs minimum (fastest %.1fs): %v", len(tooShort), nSeeds, minT, durs[0], tooShort)
	}
	if len(stalled) > 0 {
		t.Errorf("%d/%d seeds hit the guard (stranded): %v", len(stalled), nSeeds, stalled)
	}
}

// TestVerticalV10SpawnInsideBore is THE fairness regression test: it walks
// every spawn position across 40 Fisher-Yates permutations and asserts the
// marble's SURFACE (centre ± pV4Radius) sits inside both the floor walls and
// the containment bore at t=0. This is the property v9 violated for the two
// outermost lateral slots — they spawned past the ±4.5 walls of drop() and
// inside the 5.3-radius bore, so the sim's first frame kicked them inward
// while centred marbles spawned cleanly.
//
// The test reads the spawn position, walks the centerline polyline to find
// the segment containing that spawn (by closest-point projection), then
// checks the spawn lies inside the walls (lateral excursion + radius ≤ the
// known horn width for that facet) AND inside the bore (nearestCenterlineDist
// + radius ≤ the bore radius for that facet). A failure here means the horn
// widening is too narrow for the symStaggerSpawns lateral range and v10 has
// regressed to the v9 bug it was created to fix.
func TestVerticalV10SpawnInsideBore(t *testing.T) {
	const (
		n      = 8
		radius = pV4Radius
		margin = pV4TubeMargin
		// Horn floor widths in order (matches hornWidths in
		// course_procedural.go:hornStart — keep in sync).
	)
	hornWidths := []float64{19.0, 17.0, 15.0, 13.0, 11.0, 9.0}
	// Centerline vertex 0 is the start (0, pTop, 0); vertices 1..6 are the
	// ends of horn facets 1..6 (each adding pFacet along dirAt(pDropSlope)).
	// A spawn whose closest centerline segment is i→i+1 belongs to horn
	// facet (i+1) — width hornWidths[i].
	type spawnIssue struct {
		seed  string
		slot  int
		facet int    // 1-based facet index
		why   string // wall vs bore
		got   float64
		limit float64
		pos   Vec3
		lat   float64
		bore  float64
	}
	var issues []spawnIssue
	worstLatMargin := math.Inf(1)
	worstBoreMargin := math.Inf(1)
	for _, seed := range verticalSeeds(40) {
		course := verticalV10(n, NewRNG(seed))
		cl := course.Centerline
		if len(cl.pts) < 1+len(hornWidths) {
			t.Fatalf("seed %x: centerline has %d points, need ≥%d for horn coverage",
				seed.ServerSeed[:3], len(cl.pts), 1+len(hornWidths))
		}
		for slot, p := range course.Spawns {
			// Lateral excursion from centerline = distance from spawn to the
			// nearest point on the polyline. For a horn spawn that is the
			// perpendicular distance to the dirAt(pDropSlope) ray.
			lat := nearestCenterlineDist(cl, p)
			// Find which horn segment contains the projection. Walk the first
			// len(hornWidths) segments; pick the segment whose closest point
			// is nearest p.
			bestSeg := -1
			bestD := math.Inf(1)
			for i := 0; i < len(hornWidths); i++ {
				cp := closestOnSegment(p, cl.pts[i], cl.pts[i+1])
				d := p.Sub(cp).Len()
				if d < bestD {
					bestD = d
					bestSeg = i
				}
			}
			if bestSeg < 0 {
				t.Fatalf("seed %x slot %d: no horn segment closest? (spawn %+v)", seed.ServerSeed[:3], slot, p)
			}
			w := hornWidths[bestSeg]
			halfW := w * 0.5
			boreR := halfW + margin
			latLimit := halfW - radius  // marble surface stays inside walls
			boreLimit := boreR - radius // marble surface stays inside bore

			if m := latLimit - lat; m < worstLatMargin {
				worstLatMargin = m
			}
			if m := boreLimit - lat; m < worstBoreMargin {
				worstBoreMargin = m
			}

			if lat > latLimit {
				issues = append(issues, spawnIssue{
					seed: string(seed.ServerSeed[:3]), slot: slot, facet: bestSeg + 1,
					why: "wall", got: lat, limit: latLimit, pos: p, lat: lat, bore: boreLimit,
				})
			}
			if lat > boreLimit {
				issues = append(issues, spawnIssue{
					seed: string(seed.ServerSeed[:3]), slot: slot, facet: bestSeg + 1,
					why: "bore", got: lat, limit: boreLimit, pos: p, lat: lat, bore: boreLimit,
				})
			}
		}
	}
	t.Logf("v10 spawn-inside-bore: worst wall margin %.3fu, worst bore margin %.3fu over 40 seeds × %d slots",
		worstLatMargin, worstBoreMargin, n)
	if len(issues) > 0 {
		// Don't dump 40·8 lines if every seed fails — just the first few.
		max := 8
		if len(issues) < max {
			max = len(issues)
		}
		for _, it := range issues[:max] {
			t.Errorf("seed %x slot %d facet %d (%s): lateral %.3fu > limit %.3fu (spawn %+v)",
				[]byte(it.seed), it.slot, it.facet, it.why, it.got, it.limit, it.pos)
		}
		t.Fatalf("%d spawn fairness violations (showed first %d) — horn widths too narrow for symStaggerSpawns range",
			len(issues), max)
	}
}
