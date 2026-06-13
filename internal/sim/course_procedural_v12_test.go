package sim

import (
	"math"
	"sort"
	"testing"
)

// vertical@v12 = v11 with the horn replaced by solidHornStart: ONE wide floor
// box plus TWO TILTED wall boxes per horn (no tube wrapper). Driving Vlad
// feedback: msg 1475 «зубцы остались. В чем проблема сделать одну сплошную
// стену под нужным углом?» — v11's N=15 micro-facet horn still showed visible
// wall fins in the rendered scene.
//
// Tests below mirror v11's coverage but adapted for v12 invariants:
//
//   - V12WellFormed: physics knobs inherited (MinRoll/Recovery/Catchup/randomized).
//     Tube count is LOWER than v11 because the horn no longer contributes 15
//     tubes — only the drop()/middle/funnel/finish floors do. We assert a
//     tube floor (≥pV5Nodes) without the v11-specific +pV11HornSegments bump.
//   - V12HornColliderCount: locks the "3 horn colliders" invariant. If a future
//     change accidentally re-adds tube wrappers or stepped facets to the horn,
//     this catches the regression before deploy.
//   - V12Contained: bore-escape sweep using v12's lateral envelope (outer
//     wall lateral ±9.5 at horn back, same as v10/v11).
//   - V12Duration: 120-seed band. Same middle-run palette as v11 → same
//     expected duration shape (min ≥30s, p99 well under 115s guard).
//   - V12SpawnInsideBore: spawns must clear the SOLID TILTED walls — for each
//     spawn slot, compute the perpendicular distance from the spawn to the
//     wall plane and require it ≥ pV4Radius. Different geometry than v11's
//     per-facet check, so the assertion is rewritten here.
//   - V12NoDynamicObstacles: belt-and-braces, same as v11.

func TestVerticalV12WellFormed(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(30) {
		course := verticalV12(n, NewRNG(seed))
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
			t.Errorf("seed %x: v12 must shuffle spawn slots (inherited from v5)", seed.ServerSeed[:3])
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
		// Horn contributes 0 tubes (solid walls instead). drop() + middle nodes +
		// funnel + finish each call addFloorOver → addTube. Floor ≥ pV5Nodes is
		// the same shape as v11's after subtracting the horn tubes.
		if tubes < pV5Nodes {
			t.Errorf("seed %x: only %d tube segments; drop()+middle+funnel+finish should produce ≥%d",
				seed.ServerSeed[:3], tubes, pV5Nodes)
		}
	}
}

// TestVerticalV12HornColliderCount locks the v12 invariant from SP9 #145:
// the horn is EXACTLY 3 colliders (1 floor + 2 tilted walls). v11 had 60
// (15 floors + 30 walls + 15 tubes). If a future change accidentally
// reintroduces stepping or tube wrappers in the horn, this catches it
// immediately. Identifies the horn by the FIRST three Box colliders of the
// built course (solidHornStart runs before drop() and is the only thing
// that appends boxes directly via g.b.add).
func TestVerticalV12HornColliderCount(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(8) {
		course := verticalV12(n, NewRNG(seed))
		// First 3 colliders must be the horn floor + 2 walls (all Boxes).
		if len(course.Colliders) < 3 {
			t.Fatalf("seed %x: course has only %d colliders, need ≥3 for the horn",
				seed.ServerSeed[:3], len(course.Colliders))
		}
		for i := 0; i < 3; i++ {
			if _, ok := course.Colliders[i].(Box); !ok {
				t.Errorf("seed %x: collider %d is %T, expected Box (horn floor/wall)",
					seed.ServerSeed[:3], i, course.Colliders[i])
			}
		}
		// Critically: collider [3] (the FIRST post-horn collider) must NOT be a
		// Tube fragment of the horn — it should be drop()'s floor Box.
		if _, ok := course.Colliders[3].(Box); !ok {
			t.Errorf("seed %x: collider [3] is %T, expected drop()'s Box floor (horn should only emit 3 colliders)",
				seed.ServerSeed[:3], course.Colliders[3])
		}
	}
}

func TestVerticalV12Contained(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const n = 8
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v12", MarbleCount: n, Forms: equalForms(n)}
	const slack = 1.0
	// solidHornStart starts at width 19 (walls at ±9.5 lateral). Bore radius
	// cap matches v10/v11: 10.3 + slack. After the horn the envelope collapses
	// to v9's max bore (boreMaxLateral 7.1).
	const v12MaxR = 10.3
	limit := math.Max(v12MaxR, boreMaxLateral) + slack
	worstSeen := 0.0
	for i, seed := range verticalSeeds(40) {
		course := verticalV12(n, NewRNG(seed))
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
	t.Logf("v12 contained: worst lateral excursion %.2f of %.2f limit over 40 seeds", worstSeen, limit)
}

// TestVerticalV12Duration mirrors v11's sweep. Same obstacle-free palette →
// expect a similar distribution. Solid-wall horn has fewer collisions early
// (smooth slide vs facet-bouncing), so the min might be slightly lower; we
// keep min=30 and guard=115 like v11.
func TestVerticalV12Duration(t *testing.T) {
	if testing.Short() {
		t.Skip("full-length 3D sims; run without -short")
	}
	const (
		nSeeds = 120
		n      = 8
		minT   = 30.0
		guardT = 115.0
	)
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v12", MarbleCount: n, Forms: equalForms(n)}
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
	t.Logf("v12 duration over %d seeds: min=%.1f p50=%.1f p90=%.1f p99=%.1f max=%.1f",
		nSeeds, durs[0], pct(0.5), pct(0.9), pct(0.99), durs[nSeeds-1])
	if len(tooShort) > 0 {
		t.Errorf("%d/%d seeds ran under the %.0fs minimum (fastest %.1fs): %v", len(tooShort), nSeeds, minT, durs[0], tooShort)
	}
	if len(stalled) > 0 {
		t.Errorf("%d/%d seeds hit the guard (stranded): %v", len(stalled), nSeeds, stalled)
	}
}

// TestVerticalV12SpawnInsideBore is the fairness regression for v12. The horn
// is a single tilted-wall wedge — for each spawn slot we compute the
// perpendicular distance from the spawn point to BOTH wall planes (right and
// left). The marble surface (radius pV4Radius) must clear both planes with
// margin. This replaces v11's per-facet midpoint-width check (which only made
// sense for the stepped/smooth-stepped horn).
//
// Wall plane construction matches solidHornStart exactly:
//
//	right wall inner-face line: ((+wStart/2, top, 0) → (+wEnd/2, top, length))
//	   in the segment's local frame (where top = pV4Top, length = pFacet*6),
//	   converted to world via the segment basis (right, up, dir).
//
// "Distance to wall plane" is the perpendicular distance from the spawn point
// to the wall line projected onto the xz-plane perpendicular to dir. Walls
// extend in y over wallHeight, but spawns sit at y≈pV4Top (above the floor
// by spawn stagger), well within the wall span, so the y-extent doesn't
// affect the perpendicular measurement.
func TestVerticalV12SpawnInsideBore(t *testing.T) {
	const (
		n      = 8
		radius = pV4Radius
	)
	const wStart, wEnd = 19.0, 9.0
	const length = pFacet * 6.0
	halfDiff := (wStart - wEnd) * 0.5

	// Local-frame wall-line points and normalized outward normal for each side.
	// Computed once (identical for every seed; geometry is RNG-free).
	wLLocal := Vec3{-halfDiff, 0, length}.Normalize() // right wall long axis (local)
	wOutLocalR := Vec3{0, 1, 0}.Cross(wLLocal)        // right outward normal
	wLLocalLeft := Vec3{halfDiff, 0, length}.Normalize()
	wOutLocalL := wLLocalLeft.Cross(Vec3{0, 1, 0}) // left outward normal

	type spawnIssue struct {
		seed  string
		slot  int
		side  string
		got   float64
		limit float64
		pos   Vec3
	}
	var issues []spawnIssue
	worstMargin := math.Inf(1)

	// The horn always starts at (0, pV4Top, 0) with dir = dirAt(pDropSlope) and
	// head = (0, 0, 1), so the segment basis is the same for every seed and
	// only the spawn slots (RNG-shuffled) differ. Compute the basis once.
	dir := Vec3{0, 0, 1}                                 // head before dirAt
	dirAt := Vec3{dir.X, -pDropSlope, dir.Z}.Normalize() // matches g.dirAt(pDropSlope)
	right, up := frame(dirAt)
	hornStartWorld := Vec3{0, pV4Top, 0}

	// Convert local-frame vectors and points to world.
	toWorldVec := func(lx, ly, lz float64) Vec3 {
		return right.Scale(lx).Add(up.Scale(ly)).Add(dirAt.Scale(lz))
	}
	// Wall back-anchor (z=0 in local) in world coords.
	rightAnchorWorld := hornStartWorld.Add(toWorldVec(+wStart*0.5, 0, 0))
	leftAnchorWorld := hornStartWorld.Add(toWorldVec(-wStart*0.5, 0, 0))
	wOutRWorld := toWorldVec(wOutLocalR.X, wOutLocalR.Y, wOutLocalR.Z)
	wOutLWorld := toWorldVec(wOutLocalL.X, wOutLocalL.Y, wOutLocalL.Z)

	for _, seed := range verticalSeeds(40) {
		course := verticalV12(n, NewRNG(seed))
		for slot, p := range course.Spawns {
			// Signed perpendicular distance from spawn to each wall plane. Positive
			// = INSIDE the wedge (away from wall in the inward direction). The wall
			// plane's outward normal is wOut*; INWARD distance = -(p - anchor)·wOut.
			distR := -(p.Sub(rightAnchorWorld).Dot(wOutRWorld))
			distL := -(p.Sub(leftAnchorWorld).Dot(wOutLWorld))

			limit := radius // marble surface must clear the wall plane by ≥ 0 (with radius accounted)
			if distR-limit < worstMargin {
				worstMargin = distR - limit
			}
			if distL-limit < worstMargin {
				worstMargin = distL - limit
			}
			if distR < limit {
				issues = append(issues, spawnIssue{
					seed: string(seed.ServerSeed[:3]), slot: slot, side: "right",
					got: distR, limit: limit, pos: p,
				})
			}
			if distL < limit {
				issues = append(issues, spawnIssue{
					seed: string(seed.ServerSeed[:3]), slot: slot, side: "left",
					got: distL, limit: limit, pos: p,
				})
			}
		}
	}
	t.Logf("v12 spawn-inside-wall: worst wall margin %.3fu over 40 seeds × %d slots", worstMargin, n)
	if len(issues) > 0 {
		max := 8
		if len(issues) < max {
			max = len(issues)
		}
		for _, it := range issues[:max] {
			t.Errorf("seed %x slot %d %s wall: inward dist %.3fu < required %.3fu (spawn %+v)",
				[]byte(it.seed), it.slot, it.side, it.got, it.limit, it.pos)
		}
		t.Fatalf("%d spawn fairness violations (showed first %d) — solidHornStart wall plane intrudes on a spawn slot",
			len(issues), max)
	}
}

func TestVerticalV12NoDynamicObstacles(t *testing.T) {
	const n = 8
	for _, seed := range verticalSeeds(30) {
		course := verticalV12(n, NewRNG(seed))
		if len(course.Dynamics) != 0 {
			t.Errorf("seed %x: v12 has %d dynamic colliders, want 0 (obstacles stripped per Vlad msg 1463). Types: %s",
				seed.ServerSeed[:3], len(course.Dynamics), dynamicTypeNames(course.Dynamics))
		}
	}
}
