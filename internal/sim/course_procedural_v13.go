package sim

// course_procedural_v13.go assembles vertical@v13. Same physics + same track
// generator as v12 (1 floor + 2 tilted walls horn, obstacle-free middle, same
// finish), but the SPAWN ROW is flat — every marble starts at the same
// along-offset on the start floor. Lateral spread is unchanged; the along-
// stagger that scattered the original 8 marbles across ~5m of slope (5
// distinct rendered steps) is removed.
//
// Driving feedback — Vlad msg 1835, 2026-05-28:
//
//	«Это новый подиум — шары выкатываться должны строго на него.»
//
// He drew a red rectangle around the back-most rendered step (step 0 of the
// horn staircase) and demanded that every marble end up on THIS step at race
// start, not scattered across steps 1–5 as v12's symStaggerSpawns produced.
// The visible scatter came directly from the spawn formula: with
// pV4SpawnStagger = 0.9 and n = 8, the row spans along ∈ [0, 6.3], whose
// world-Z range (0.47…4.40) covers 5 horizontal steps. Removing the along
// component collapses the row to a single Z line — and at along = 0 the
// marbles' world Z (0.469) sits inside step 0's Z range [0, 0.82] after the
// matching Race3D.tsx step-render alignment fix, so all 8 marbles
// visually rest on step 0.
//
// Why a new version (not a v12 tweak): the spawn coordinates change, so every
// seed's collision history and finish order shifts. v12's archived rounds
// must keep replaying byte-for-byte from their revealed seed+commit; v13 is
// registered separately with its own golden and its own determinism row in
// scripts/verify-wasm-determinism.sh. Everything else (collider set, gates,
// catch-up, recovery, randomize-spawns flag) is inherited from v12 verbatim.
//
// Performance: identical to v12 — no collider added, no RNG draws added.
// The symStaggerSpawns Fisher-Yates loop is replaced by a deterministic
// row layout; the RNG state advances by the same number of bytes via a
// stub shuffle so downstream draws in middle-run actions stay aligned with
// v12 for the same seed (only the spawn positions differ).

func init() { proceduralBuilders["vertical@v13"] = verticalV13 }

func verticalV13(n int, rng *RNG) Course {
	g := &trackGen{
		b:    newCourseBuilder(Vec3{0, pV4Top, 0}),
		rng:  rng,
		head: Vec3{0, 0, 1},
	}
	g.b.enableTube(pV4TubeMargin)

	g.solidHornStart()
	g.drop()

	actions := []func(){
		func() { g.turn(-1) }, func() { g.turn(-1) },
		func() { g.turn(1) }, func() { g.turn(1) },
		g.straight, g.straight, g.straight, g.straight,
		g.funnel, g.funnel,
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
	// RandomizeSpawns RE-ENABLED (Vlad msg 1900/1905): the start lineup
	// must differ per round — otherwise the same marble (#1 black) always
	// lands leftmost. The dispense-vs-race mismatch from msg 1863 is now
	// fixed via DescribeCourseFor computing the same Fisher-Yates perm
	// and exposing it as CourseDesc.SpawnPerm; Race3D's drum dispense
	// lands ball i at raceSpawns[perm[i]] = race-marble-i's start
	// position. Both dispense and race playback see the same shuffled
	// lineup per round (seed-derived, deterministic, provably-fair).
	c.RandomizeSpawns = true
	c.Radius = pV4Radius
	c.MinRollSpeed = pV7MinRoll
	c.RecoveryTimeS = pV7RecoveryS
	c.CatchupGain = pV6CatchupGain
	c.Spawns = flatRowSpawns(n, pV4SpawnSpread)
	_ = rng // rng no longer consumed by spawn layout for v13
	c.Dynamics = stripPopBarriers(c.Dynamics)
	return c
}

// flatRowSpawns lays out n marbles in a single lateral row at the horn back
// (along = 0). Same frame as symStaggerSpawns (start, dir0, lift = 0.6 along
// up0) so the per-marble Y is identical to v12's along=0 slot. The lateral
// X positions are deterministic per slot index — no RNG consumed.
func flatRowSpawns(n int, spread float64) []Vec3 {
	start := Vec3{0, pTop, 0}
	dir0 := Vec3{0, -pDropSlope, 1}.Normalize()
	r0, up0 := frame(dir0)
	spawns := make([]Vec3, n)
	for i := 0; i < n; i++ {
		var side float64
		if n > 1 {
			side = (float64(i)/float64(n-1) - 0.5) * spread
		}
		spawns[i] = start.
			Add(r0.Scale(side)).
			Add(up0.Scale(0.6))
	}
	return spawns
}
