package sim

// course_procedural_v14.go assembles vertical@v14: identical to v13 (flat spawn
// row, same horn/drop/finish, same physics constants) but ADDS a cross-track
// "connector" obstacle — a chess piece that slides back and forth across the lane
// on a short runway segment, joining procedural fragments (Vlad msg 1994/1999).
// v13 was obstacle-free; v14 introduces this one moving obstacle.
//
// Why a new version (not a v13 tweak): the connector adds a dynamic collider AND
// lengthens the action palette, so g.intn draws shift and every seed's collision
// history + finish order changes. v13's archived rounds must keep replaying
// byte-for-byte; v14 is registered separately with its own golden and its own
// determinism row in scripts/verify-wasm-determinism.sh.
//
// Determinism: the connector slides on the triangle/triSlope int-truncation
// helpers (only + - * / sqrt) like MovePlatform, so native == wasm bit-for-bit.

const (
	pConnPieceR    = 1.2        // chess-piece sphere radius (the obstacle); diameter 2.4 in a 9-wide lane
	pConnEdgeGap   = 0.5        // gap kept between the piece and each lane wall at the sweep extremes
	pConnPeriodLo  = 1.6        // min seconds per full cross-lane sweep
	pConnPeriodHi  = 2.6        // max seconds per full cross-lane sweep
	pConnRunwayLen = pFacet * 2 // along-course length of the runway segment
)

func init() { proceduralBuilders["vertical@v14"] = verticalV14 }

// connector lays a short flat runway segment and floats a chess-piece sphere that
// slides ACROSS the lane over it as a moving obstacle. The runway is a normal
// floor (so a bumped marble always has floor beneath it); the piece sweeps ±Amp
// laterally, leaving pConnEdgeGap to each wall so the lane is never fully blocked.
func (g *trackGen) connector() {
	start := g.b.cursor()
	dir := g.dirAt(pCruise)
	r, up := frame(dir)
	g.b.addFloorOver(dir, pConnRunwayLen, pWidth, vFloorThick, pOverlap)

	// Piece sits at the runway centre, its sphere resting PieceR above the floor.
	c0 := start.Add(dir.Scale(pConnRunwayLen * 0.5)).Add(up.Scale(pConnPieceR))
	period := g.f(pConnPeriodLo, pConnPeriodHi)
	g.b.addDynamic(ConnectorChessPiece{
		Center0: c0,
		Axis:    r,
		Up:      up,
		Dir:     dir,
		PieceR:  pConnPieceR,
		Amp:     pWidth*0.5 - pConnPieceR - pConnEdgeGap,
		Phase:   g.f(0, period),
		Period:  period,
	})
}

func verticalV14(n int, rng *RNG) Course {
	g := &trackGen{
		b:    newCourseBuilder(Vec3{0, pV4Top, 0}),
		rng:  rng,
		head: Vec3{0, 0, 1},
	}
	g.b.enableTube(pV4TubeMargin)

	g.solidHornStart()
	g.drop()

	// A guaranteed connector right after the opening drop so every round shows the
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
	// RandomizeSpawns + flat row inherited verbatim from v13 (see its comment).
	c.RandomizeSpawns = true
	c.Radius = pV4Radius
	c.MinRollSpeed = pV7MinRoll
	c.RecoveryTimeS = pV7RecoveryS
	c.CatchupGain = pV6CatchupGain
	c.Spawns = flatRowSpawns(n, pV4SpawnSpread)
	c.Dynamics = stripPopBarriers(c.Dynamics)
	return c
}
