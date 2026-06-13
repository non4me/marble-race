package sim

// course_procedural_v4.go assembles vertical@v4: the same seed-driven procedural
// idea as v3, but (1) wrapped in a continuous containment bore (a glass tube) so
// a marble can NEVER leave the track no matter how a drop, seesaw or mine flings
// it, (2) longer — every seed runs at least a full minute — and (3) drawn from an
// action-weighted palette that guarantees frequent funnels and seesaws so the
// race is a melee of collisions, bends and pop-ups rather than a gentle roll.
//
// v3 is left completely untouched: its archived, already-settled rounds must stay
// reproducible from their revealed seed + commit, so v4 is a new registered
// version with its own golden. The node methods (straight/turn/drop/funnel/…) and
// the determinism contract are shared with v3 via trackGen — see
// course_procedural.go for the steering/no-trig rules.

func init() { proceduralBuilders["vertical@v4"] = verticalV4 }

// v4 layout knobs. Changing any of these changes every v4 outcome and needs a
// version bump (vertical@v5).
const (
	pV4Top        = 220.0 // world Y of the start (cosmetic; duration is set by the node run)
	pV4TubeMargin = 0.8   // bore radius = floor half-width + this. Matched to the
	// r=0.8 marble (SP8 #3): a marble centred at the floor edge has its surface at
	// floor edge + radius = bore wall, so the bore clears the doubled ball without
	// over-constraining it inward, while the dome still stops launches.
	pV4Nodes = 20 // middle-sequence node count, tuned so the fastest seed still runs ≥60s
	// (over 120 seeds: 16 nodes floored at ~61s, 18 nodes had one seed at 59.5s, so
	// 20 adds margin; the slowest seed still finishes near ~99s, well under the 120s
	// simulate guard).
	pV4FunnelEach = 3 // insert a re-bunching funnel every Nth middle node (slows + re-packs)
	pV4Seesaw1    = 4 // two guaranteed seesaw positions in the middle run
	pV4Seesaw2    = 11
	// pV4Radius is the SP8 doubled marble (twice the 0.4 engine default). v4
	// authors all its clearances (bore = pV4TubeMargin, spawn spread/stagger) to
	// this ball and sets Course.Radius so the sim runs v4 at 0.8 while the legacy
	// courses stay at the 0.4 default. The frontend renders v4 at this radius too.
	pV4Radius = 0.8
	// Spawn row for the r=0.8 ball: wider spread and deeper queue stagger than the
	// r=0.4 default so the doubled marbles start without overlapping (a 0.8 ball
	// has a 1.6 diameter; the 0.45 default stagger would stack them).
	pV4SpawnSpread  = 12.0
	pV4SpawnStagger = 0.9
)

// verticalV4 assembles a fresh tubed course: an opening plunge, a long
// action-weighted middle run with periodic funnels and two guaranteed seesaws,
// then a re-bunching funnel and the finish basin.
func verticalV4(n int, rng *RNG) Course { return verticalV4n(n, pV4Nodes, rng) }

// verticalV4n is verticalV4 with the middle-run node count as a parameter, so the
// duration sweep can probe how node count maps to race length without editing the
// const. Production always uses pV4Nodes via verticalV4.
func verticalV4n(n, nodes int, rng *RNG) Course {
	g := &trackGen{
		b:    newCourseBuilder(Vec3{0, pV4Top, 0}),
		rng:  rng,
		head: Vec3{0, 0, 1},
	}
	g.b.enableTube(pV4TubeMargin) // every floor segment from here on is wrapped in a bore

	g.drop() // open with a plunge so the field arrives at node 1 with speed

	// Action-weighted palette: bends, bumpers and the dynamic nodes dominate so
	// the run is full of deflection and contact; a plain straight is rare (just a
	// breather). Funnels and seesaws are injected structurally below, not drawn.
	//
	// Deliberately NO random drop here. A drop is the one fast node (a steep plunge
	// the field clears in a blink), so a drop-heavy random draw produced layouts
	// that finished in ~50s while drop-light ones ran ~90s — too wide a band to
	// guarantee the ≥60s floor without an impractically long track. The opening
	// plunge gives the field its entry speed; from there every node is medium-paced,
	// which both narrows the duration band and keeps the action continuous.
	actions := []func(){
		func() { g.turn(-1) }, func() { g.turn(-1) },
		func() { g.turn(1) }, func() { g.turn(1) },
		g.bumpers, g.bumpers, g.bumpers,
		g.mine, g.mine,
		g.barrier, g.barrier,
		g.platform, g.platform,
		g.straight,
	}

	for i := 0; i < nodes; i++ {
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

	c := g.b.Build([]float64{0.2, 0.4, 0.6, 0.8, 1.0}, openingSpawnsCfg(n, pV4SpawnSpread, pV4SpawnStagger), Vec3{0, -9.8, 0})
	c.RandomizeSpawns = true
	c.Radius = pV4Radius // run v4 with the doubled marble (SP8 #3)
	return c
}
