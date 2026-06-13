package sim

// course_procedural_v10.go assembles vertical@v10: the SAME tubed, action-
// weighted layout as v9 (the prior production course), preceded by a
// deterministic horn-shape widening at the very top so every spawn slot
// lands cleanly inside the walls AND the containment bore. Fixes the lateral
// bias that consistently disadvantaged edge marbles at t=0.
//
// SP9 #138 (Vlad msgs 1447–1452, 2026-05-25):
//
//	«У всех шаров должны быть одинаковые стартовые возможности»
//	«трек должен быть широким в начале и плавно сужаться до текущей ширны»
//	«Плаза как таковая не нужно вообще. Стартовый подиум должен быть уже
//	 над треком что бы шары сразу попадали на трек»
//
// Root cause of the bias: openingSpawnsCfg lays the spawn row at lateral
// ∈ [-pV4SpawnSpread/2, +pV4SpawnSpread/2] = [-6, +6] (n=8, spread=12), but
// pre-v10 the very first floor segment was drop() at pWidth=9 (walls ±4.5,
// bore R=5.3). Marble radius pV4Radius=0.8, so the outermost slots had
// their SURFACES at ±6.8 — outside the walls and penetrating the bore by
// ~1.5u. The sim's first frame reflected those marbles inward while
// centred slots spawned cleanly, gifting the lateral bias every race.
//
// What v10 changes (sim-authoritative):
//
//  1. NEW: g.hornStart() prepended before g.drop(). Six widening facets
//     [19, 17, 15, 13, 11, 9] at pDropSlope; facet 6 matches pWidth
//     exactly so the seam to drop() is a zero-step width transition (no
//     inward wall jump). By facet 3 — the deepest facet a spawn slot can
//     occupy under the symStaggerSpawns permutation (world Z≈4.41 for the
//     deepest along-offset) — walls are at ±7.5 and bore R=8.3, so the
//     worst-case lateral-6 spawn has its surface ±6.8 sitting 0.7u inside
//     the walls and 1.5u inside the bore. No edge-kick. See hornStart's
//     comment in course_procedural.go for the full per-facet table.
//     hornStart draws no RNG, so the action-sequence RNG flow from
//     g.drop() onward is byte-identical to v9 for the same seed.
//
//  2. INHERITS unchanged: v5 23-node middle run, v6 CatchupGain, v7 doubled
//     MinRollSpeed + soft-recovery, v8 Fisher-Yates symStaggerSpawns over
//     along-offsets, v9 stripPopBarriers. Same r=0.8 ball, same gates,
//     same RandomizeSpawns, same spawn lateral spread.
//
// Why a new version (not a v9 tweak): the 6 prepended facets change the
// centerline (more vertices), the first colliders the marbles meet, and
// therefore Finish/Checkpoints for every seed. v9's archived, already-
// settled rounds must stay reproducible from their revealed seed + commit,
// so v10 is registered separately with its own golden and its own native↔
// wasm determinism row in scripts/verify-wasm-determinism.sh.
//
// Inline build (not delegated to verticalV4n): the horn must be added
// BETWEEN the trackGen construction and g.drop(), and the v5→v4n→v6→...→v9
// chain has no hook to inject a pre-drop step without refactoring v4 (which
// is locked geometry). Mirroring verticalV4n's body here keeps v10 fully
// self-contained — the only change vs v4n at the build level is the one
// extra g.hornStart() line; the post-Build decorator stack is the inherited
// v5/v6/v7/v8/v9 layer assembled explicitly.

func init() { proceduralBuilders["vertical@v10"] = verticalV10 }

func verticalV10(n int, rng *RNG) Course {
	g := &trackGen{
		b:    newCourseBuilder(Vec3{0, pV4Top, 0}),
		rng:  rng,
		head: Vec3{0, 0, 1},
	}
	g.b.enableTube(pV4TubeMargin) // every floor segment from here on is wrapped in a bore

	g.hornStart() // SP9 #138: spawn-fairness widening, RNG-free
	g.drop()      // standard opening plunge — RNG flow identical to v4..v9 from here on

	// Action-weighted palette identical to verticalV4n's. Reproduced inline
	// because v10's only build-level change vs v4n is the prepended horn,
	// which the inheritance chain can't inject without refactoring v4.
	actions := []func(){
		func() { g.turn(-1) }, func() { g.turn(-1) },
		func() { g.turn(1) }, func() { g.turn(1) },
		g.bumpers, g.bumpers, g.bumpers,
		g.mine, g.mine,
		g.barrier, g.barrier,
		g.platform, g.platform,
		g.straight,
	}

	for i := 0; i < pV5Nodes; i++ {
		switch {
		case i == pV4Seesaw1 || i == pV4Seesaw2:
			g.seesaw()
		case i > 0 && i%pV4FunnelEach == 0:
			g.funnel()
		default:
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
	// v7 floor + soft-recovery (inherited from v7).
	c.MinRollSpeed = pV7MinRoll
	c.RecoveryTimeS = pV7RecoveryS
	// v6 trailer catch-up (inherited from v6).
	c.CatchupGain = pV6CatchupGain
	// v8 starting-grid permutation (inherited from v8).
	c.Spawns = symStaggerSpawns(n, pV4SpawnSpread, pV4SpawnStagger, rng)
	// v9 PopBarrier strip (inherited from v9).
	c.Dynamics = stripPopBarriers(c.Dynamics)
	return c
}
