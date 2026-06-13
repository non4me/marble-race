package sim

// course_procedural_v11.go assembles vertical@v11: smooth-taper horn + all
// dynamic obstacles stripped from the middle palette. The clean baseline Vlad
// asked for before re-introducing chess obstacles and bench scenery (Vlad msgs
// 1463 + 1464, 2026-05-25):
//
//	«убери все препятствия с трека - вернемся к ним позже когда будут
//	 утверждены все шахматные фигуры и ты будет утвержден дизайн скамейки»
//	«сужение должно быть ПЛАВНЫМ а не зубчатая стенка за которую сразу на
//	 старте ударяются и тормозят боковые шары»
//
// Two changes vs v10 (sim-authoritative):
//
//  1. g.smoothHornStart() replaces g.hornStart(). The same six-facet length
//     and same start/end widths (19→9), but subdivided into pV11HornSegments
//     (currently 15) micro-facets with linearly interpolated widths. Inner-wall
//     step at every seam is 5/N = 0.333u — well under marble radius pV4Radius=0.8 —
//     so the marble surface stays in contact with BOTH facets across the seam
//     (continuous roll, not the ~1u perpendicular slam that made v10's outer
//     marbles brake at the start). See smoothHornStart's doc in
//     course_procedural.go for the full derivation, including why N=15 was
//     chosen over N=40 (per-sim cost; resolveStatic has no broadphase).
//
//  2. Action palette has zero dynamic obstacles. v10's palette mixed
//     {turn, bumpers, mine, barrier, platform, straight}; v11 keeps only
//     {turn, straight, funnel} so the middle run is pure geometry — no popping
//     mines, no barriers, no rocking platforms, no bumpers. The pre-placed
//     seesaws (at indices pV4Seesaw1/pV4Seesaw2 in v4..v10) are also dropped;
//     those slots become straight facets. The final pre-finish funnel and the
//     finish() basin are kept — they're not "obstacles," they're the track
//     shape itself. PopBarriers (already stripped in v9/v10 via the
//     stripPopBarriers decorator) stay stripped.
//
// Why a new version (not a v10 tweak): both changes alter the collider set
// and the centerline, so every seed produces different Finish/Checkpoint
// outcomes. v10's archived rounds must keep replaying byte-for-byte from
// their revealed seed+commit, so v11 is registered separately with its own
// golden and its own determinism row in scripts/verify-wasm-determinism.sh.
// When chess obstacles + bench-pedestal scenery are approved, they get reintroduced
// behind their own version numbers (v12, v13, …) — never by mutating v11.

func init() { proceduralBuilders["vertical@v11"] = verticalV11 }

func verticalV11(n int, rng *RNG) Course {
	g := &trackGen{
		b:    newCourseBuilder(Vec3{0, pV4Top, 0}),
		rng:  rng,
		head: Vec3{0, 0, 1},
	}
	g.b.enableTube(pV4TubeMargin) // continuous bore from horn through finish

	g.smoothHornStart() // SP9 #141: pV11HornSegments linear taper, RNG-free
	g.drop()            // standard opening plunge (RNG flow starts here)

	// Obstacle-free action palette. Only {turn, straight, funnel} — no bumpers,
	// no mine, no barrier, no platform, no seesaw. Weights are roughly tuned to
	// match v10's run length: more straights to keep the track from being all
	// turns, and a couple of funnels per random pick to maintain re-bunching
	// density similar to the seesaw-replaced positions.
	actions := []func(){
		func() { g.turn(-1) }, func() { g.turn(-1) },
		func() { g.turn(1) }, func() { g.turn(1) },
		g.straight, g.straight, g.straight, g.straight,
		g.funnel, g.funnel,
	}

	for i := 0; i < pV5Nodes; i++ {
		switch {
		case i > 0 && i%pV4FunnelEach == 0:
			g.funnel() // keep the periodic re-bunch; funnel isn't an "obstacle"
		default:
			// Where v10 placed seesaws (pV4Seesaw1 / pV4Seesaw2), v11 just runs the
			// action draw — no special-casing, so those positions become straights/turns
			// per RNG. This drops the only large obstacle from the middle run.
			actions[g.intn(0, len(actions)-1)]()
		}
	}

	g.funnel() // re-bunch before the line
	g.finish()

	c := g.b.Build(
		[]float64{0.2, 0.4, 0.6, 0.8, 1.0},
		openingSpawnsCfg(n, pV4SpawnSpread, pV4SpawnStagger),
		Vec3{0, -9.8, 0},
	)
	c.RandomizeSpawns = true
	c.Radius = pV4Radius
	// v7 floor + soft-recovery — physics tuning, not obstacles, stays.
	c.MinRollSpeed = pV7MinRoll
	c.RecoveryTimeS = pV7RecoveryS
	// v6 trailer catch-up — fairness tuning, stays.
	c.CatchupGain = pV6CatchupGain
	// v8 starting-grid permutation — fairness, stays.
	c.Spawns = symStaggerSpawns(n, pV4SpawnSpread, pV4SpawnStagger, rng)
	// PopBarriers can't exist (the palette never calls g.barrier) but run the
	// stripper anyway as belt-and-braces — if a future palette change reintroduces
	// barrier() without thinking, this keeps the "no popping walls" invariant.
	c.Dynamics = stripPopBarriers(c.Dynamics)
	return c
}
