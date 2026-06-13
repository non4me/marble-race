package sim

// course_procedural_v15.go assembles vertical@v15: the SAME procedural layout as
// v14 (flat spawn row, solid horn start, drop, guaranteed connector, the same
// action palette + funnels + finish) but with the realistic-racing physics Vlad
// asked for in msgs 2329/2330/2331:
//
//   - Drag = pV15Drag: a linear terminal-velocity damping (world.integrate,
//     Vel *= 1 - Drag·h). The legacy engine had NO global drag — only on-contact
//     friction — so on a long descent a lucky-momentum marble accelerated without
//     bound and ran away half the track («уходит в отрыв… убирает интригу»). A
//     terminal velocity caps the top speed so the field can't string out.
//   - MinRollSpeed = pV15MinRoll: the floor is raised (10 → 16) so the back of
//     the pack keeps pace. Cap (drag) + floor (this) squeeze the speed band, so
//     the marbles run as a DENSE group like real marble races (msg 2330) and the
//     lead changes hands when the leader hits the connector obstacle and the
//     nearest rival passes (msg 2331), not from a mid-track breakaway.
//
// Measured over 60 seeds (internal/sim/v15tune_test.go): max leader-breakaway
// drops from 22% of the track (v14) to 3.5%, mid-race pack spread from 27% to
// 9%, lead-changes preserved (~5/race), virtual race length unchanged (~65 s —
// the raised floor offsets the drag, so the race doesn't drag on).
//
// Why a new version (not a v14 tweak): Drag/MinRollSpeed change every velocity,
// so every seed's finish order changes. v14's archived rounds must keep replaying
// byte-for-byte; v15 is registered separately with its own golden and its own
// determinism row in scripts/wasm-verify.mjs. Drag/floor use only + - * /, so the
// native sim stays bit-identical to the wasm verifier (native == wasm).

const (
	pV15Drag    = 1.0  // terminal-velocity damping coefficient (v_term ≈ g·sinθ / Drag)
	pV15MinRoll = 16.0 // raised down-course floor (v7..v14 used pV7MinRoll = 10)
)

func init() { proceduralBuilders["vertical@v15"] = verticalV15 }

func verticalV15(n int, rng *RNG) Course {
	g := &trackGen{
		b:    newCourseBuilder(Vec3{0, pV4Top, 0}),
		rng:  rng,
		head: Vec3{0, 0, 1},
	}
	g.b.enableTube(pV4TubeMargin)

	g.solidHornStart()
	g.drop()

	// Guaranteed connector right after the opening drop so every round shows the
	// chess-piece obstacle early; more may appear seed-placed in the middle run.
	g.connector()

	actions := []func(){
		func() { g.turn(-1) }, func() { g.turn(-1) },
		func() { g.turn(1) }, func() { g.turn(1) },
		g.straight, g.straight, g.straight, g.straight,
		g.funnel, g.funnel,
		g.connector,
	}

	for i := 0; i < pV5Nodes; i++ {
		switch {
		case i > 0 && i%pV4FunnelEach == 0:
			g.funnel()
		default:
			actions[g.intn(0, len(actions)-1)]()
		}
	}

	g.funnel()
	g.finish()

	c := g.b.Build(
		[]float64{0.2, 0.4, 0.6, 0.8, 1.0},
		openingSpawnsCfg(n, pV4SpawnSpread, pV4SpawnStagger),
		Vec3{0, -9.8, 0},
	)
	// Layout knobs inherited verbatim from v14 (flat row, randomized grid, tube).
	c.RandomizeSpawns = true
	c.Radius = pV4Radius
	c.RecoveryTimeS = pV7RecoveryS
	c.CatchupGain = pV6CatchupGain
	c.Spawns = flatRowSpawns(n, pV4SpawnSpread)
	c.Dynamics = stripPopBarriers(c.Dynamics)
	// v15 realism physics: terminal-velocity drag + raised floor (the only
	// difference from v14 — see the file header for the measured effect).
	c.MinRollSpeed = pV15MinRoll
	c.Drag = pV15Drag
	return c
}
