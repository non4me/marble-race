package sim

import (
	"fmt"
	"math"
	"sort"
	"testing"
)

// vertical@v11 = v10 with two changes (SP9 #140 + #141, Vlad msgs 1463/1464):
//   1. smoothHornStart (40 micro-facets) replaces hornStart (6 facets) — wall
//      step at every seam drops from ~1u to ~0.256u, under marble radius 0.8.
//   2. Action palette stripped of every obstacle (bumpers/mine/barrier/platform/
//      seesaw) so the middle run is pure turn/straight/funnel geometry.
//
// Tests below mirror v10's coverage but adapted for v11 invariants:
//
//   - V11WellFormed: physics knobs inherited (MinRoll/Recovery/Catchup/randomized),
//     plus the higher tube count (pV11HornSegments horn tubes + the rest).
//   - V11Contained: bore-escape sweep using v11's lateral envelope (same horn
//     start width 19 → ±9.5 walls, so the v10 limit applies).
//   - V11Duration: 120-seed band. Without obstacles the run is faster; we
//     widen the lower bound to 30s (v10's was 40s) and the guard stays 115.
//   - V11SpawnInsideBore: same fairness assertion as v10 but the bore radius
//     at every spawn slot is computed off the *interpolated* width of the
//     micro-facet the spawn falls in. Worst-case slot has to clear the walls
//     and the bore at its specific local facet.
//   - V11NoDynamicObstacles: belt-and-braces — assert the course Dynamics
//     slice contains no Mine/Barrier/Platform/Seesaw type entries. Catches a
//     regression where someone reintroduces an obstacle into v11's palette.

func TestVerticalV11WellFormed(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(30) {
		course := verticalV11(n, NewRNG(seed))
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
			t.Errorf("seed %x: v11 must shuffle spawn slots (inherited from v5)", seed.ServerSeed[:3])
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
		// 40 horn tubes (one per smoothHornStart micro-facet) + drop + middle +
		// funnel + finish tubes. pV5Nodes contributes the bulk; +40 sets the floor.
		if tubes < pV11HornSegments+pV5Nodes {
			t.Errorf("seed %x: only %d tube segments; smoothHornStart (%d) + v11 layout should produce ≥%d",
				seed.ServerSeed[:3], tubes, pV11HornSegments, pV11HornSegments+pV5Nodes)
		}
	}
}

func TestVerticalV11Contained(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const n = 8
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v11", MarbleCount: n, Forms: equalForms(n)}
	const slack = 1.0
	// smoothHornStart starts at width 19 (same as v10's facet 1) so the bore
	// radius cap is the same as v10's: 10.3 + slack. After the horn the envelope
	// collapses to v9's max bore (boreMaxLateral 7.1).
	const v11MaxR = 10.3
	limit := math.Max(v11MaxR, boreMaxLateral) + slack
	worstSeen := 0.0
	for i, seed := range verticalSeeds(40) {
		course := verticalV11(n, NewRNG(seed))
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
	t.Logf("v11 contained: worst lateral excursion %.2f of %.2f limit over 40 seeds", worstSeen, limit)
}

// TestVerticalV11Duration sweeps 120 seeds. Without obstacles the run is shorter;
// observed v10 ran p50≈59.5s, max≈71.3s. v11 should be faster (no obstacles to
// bounce off / slow on), so the lower bound drops to 30s and the upper guard
// stays at 115s. We log the distribution so any regression to "too short" / "too
// long" surfaces as a logged stat before it trips an assertion.
func TestVerticalV11Duration(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const (
		nSeeds = 120
		n      = 8
		minT   = 30.0
		guardT = 115.0
	)
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v11", MarbleCount: n, Forms: equalForms(n)}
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
	t.Logf("v11 duration over %d seeds: min=%.1f p50=%.1f p90=%.1f p99=%.1f max=%.1f",
		nSeeds, durs[0], pct(0.5), pct(0.9), pct(0.99), durs[nSeeds-1])
	if len(tooShort) > 0 {
		t.Errorf("%d/%d seeds ran under the %.0fs minimum (fastest %.1fs): %v", len(tooShort), nSeeds, minT, durs[0], tooShort)
	}
	if len(stalled) > 0 {
		t.Errorf("%d/%d seeds hit the guard (stranded): %v", len(stalled), nSeeds, stalled)
	}
}

// TestVerticalV11SpawnInsideBore is the fairness regression test for v11. With
// pV11HornSegments micro-facets the spawn might land in any of facets 1..K
// where K is the deepest facet a symStaggerSpawns slot can occupy. Slot world
// Z deepest is pV4SpawnStagger×pV4SpawnSpread/2 = 5.4u, well inside the first
// few micro-facets (each is pFacet*6/N = 1.4u long at N=15, so 5.4u falls in
// facets 1..4). We walk the first 12 micro-facet segments to be safe at any
// reasonable N. Width at facet i+1 is computed from the same midpoint-of-
// interval formula smoothHornStart uses.
func TestVerticalV11SpawnInsideBore(t *testing.T) {
	const (
		n      = 8
		radius = pV4Radius
		margin = pV4TubeMargin
	)
	const wStart, wEnd = 19.0, 9.0
	const segsToCheck = 12 // covers more than the deepest spawn Z under symStaggerSpawns
	// midpoint-of-interval width for micro-facet i ∈ [0, pV11HornSegments)
	widthForFacet := func(i int) float64 {
		t := (float64(i) + 0.5) / float64(pV11HornSegments)
		return wStart + (wEnd-wStart)*t
	}
	type spawnIssue struct {
		seed  string
		slot  int
		facet int
		why   string
		got   float64
		limit float64
		pos   Vec3
	}
	var issues []spawnIssue
	worstLatMargin := math.Inf(1)
	worstBoreMargin := math.Inf(1)
	for _, seed := range verticalSeeds(40) {
		course := verticalV11(n, NewRNG(seed))
		cl := course.Centerline
		if len(cl.pts) < 1+segsToCheck {
			t.Fatalf("seed %x: centerline has %d points, need ≥%d for horn coverage",
				seed.ServerSeed[:3], len(cl.pts), 1+segsToCheck)
		}
		for slot, p := range course.Spawns {
			// Lateral distance from spawn to the polyline (perpendicular drop onto
			// the horn ray for any spawn in the horn region).
			lat := nearestCenterlineDist(cl, p)
			bestSeg := -1
			bestD := math.Inf(1)
			for i := 0; i < segsToCheck; i++ {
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
			w := widthForFacet(bestSeg)
			halfW := w * 0.5
			boreR := halfW + margin
			latLimit := halfW - radius
			boreLimit := boreR - radius

			if m := latLimit - lat; m < worstLatMargin {
				worstLatMargin = m
			}
			if m := boreLimit - lat; m < worstBoreMargin {
				worstBoreMargin = m
			}

			if lat > latLimit {
				issues = append(issues, spawnIssue{
					seed: string(seed.ServerSeed[:3]), slot: slot, facet: bestSeg + 1,
					why: "wall", got: lat, limit: latLimit, pos: p,
				})
			}
			if lat > boreLimit {
				issues = append(issues, spawnIssue{
					seed: string(seed.ServerSeed[:3]), slot: slot, facet: bestSeg + 1,
					why: "bore", got: lat, limit: boreLimit, pos: p,
				})
			}
		}
	}
	t.Logf("v11 spawn-inside-bore: worst wall margin %.3fu, worst bore margin %.3fu over 40 seeds × %d slots",
		worstLatMargin, worstBoreMargin, n)
	if len(issues) > 0 {
		max := 8
		if len(issues) < max {
			max = len(issues)
		}
		for _, it := range issues[:max] {
			t.Errorf("seed %x slot %d facet %d (%s): lateral %.3fu > limit %.3fu (spawn %+v)",
				[]byte(it.seed), it.slot, it.facet, it.why, it.got, it.limit, it.pos)
		}
		t.Fatalf("%d spawn fairness violations (showed first %d) — smoothHornStart taper too aggressive at deepest spawn facet",
			len(issues), max)
	}
}

// TestVerticalV11NoDynamicObstacles asserts the obstacle-strip invariant from
// Vlad msg 1463: «убери все препятствия с трека». The Dynamics slice must
// contain zero entries — no PopBarriers (already stripped by stripPopBarriers),
// no Mine, no Platform, no Seesaw. If a future palette change reintroduces
// g.barrier/g.mine/g.platform/g.seesaw to v11, this catches it before deploy.
func TestVerticalV11NoDynamicObstacles(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(30) {
		course := verticalV11(n, NewRNG(seed))
		if len(course.Dynamics) != 0 {
			t.Errorf("seed %x: v11 has %d dynamic colliders, want 0 (obstacles stripped per Vlad msg 1463). Types: %s",
				seed.ServerSeed[:3], len(course.Dynamics), dynamicTypeNames(course.Dynamics))
		}
	}
}

func dynamicTypeNames(dyns []DynamicCollider) string {
	names := make(map[string]int)
	for _, d := range dyns {
		names[fmt.Sprintf("%T", d)]++
	}
	out := ""
	for k, v := range names {
		if out != "" {
			out += ", "
		}
		out += fmt.Sprintf("%s:%d", k, v)
	}
	return "{" + out + "}"
}
