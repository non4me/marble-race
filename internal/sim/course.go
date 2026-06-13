package sim

// Course is the static "polygon" a race runs through: gravity, the analytic
// collider geometry, a centerline (for progress/ranking), checkpoint gate
// thresholds along that centerline, and per-marble spawn points at the top.
//
// A course is authored for a specific marble count so spawns never overlap.
type Course struct {
	Gravity    Vec3
	Colliders  []Collider
	Centerline Centerline
	Gates      []float64
	Spawns     []Vec3
	// RandomizeSpawns makes the sim assign marbles to the spawn slots in a
	// seed-derived random order each race (Fisher-Yates from the same hidden
	// seed), so the starting grid differs every time while staying provably-fair.
	// Off by default; courses that want a fixed grid leave it false.
	RandomizeSpawns bool
	// Dynamics are time-varying colliders (mines, barriers, seesaws, platforms)
	// laid into the course alongside the static Colliders. Empty for static
	// courses. Their per-frame render state is emitted into the Timeline.
	Dynamics []DynamicCollider
	// Radius is the marble radius this course was authored for. Zero means "use
	// the engine default" (marbleRadius). Per-course so a track can size its
	// clearances (tube bore, spawn spread, funnel throats) to a specific ball:
	// vertical@v4 sets 0.8 (the SP8 doubled marble), while v1/v2/v3/test keep the
	// 0.4 default and their byte-for-byte golden outcomes.
	Radius float64
	// MinRollSpeed enforces a per-step minimum down-course speed proportional to
	// the local descent: each still-racing marble's along-tangent speed is topped
	// up to MinRollSpeed·max(0,-tan.Y) (the local sinθ), so a marble never crawls
	// slower than it would freely roll down the actual slope. Zero disables it —
	// legacy courses (v1–v4/test) leave it 0 and keep their byte-for-byte goldens;
	// only the engine path is shared, gated on >0. vertical@v5 (SP8 #3) sets it to
	// cure the end-of-race crawl on the gentle finish basin. Uses only +−*/, so the
	// native sim stays bit-identical to the wasm verifier (native==wasm).
	MinRollSpeed float64
	// CatchupGain accelerates the back of the field once the podium is decided
	// (SP9 #38 — Vlad: "после того как определилась тройка лидеров ускоряй
	// остальные шары; они часто по прежнему плетутся еле еле"). Once 3 marbles
	// have finished, each still-racing marble's MinRollSpeed floor is multiplied
	// by (1+CatchupGain) — so the trailers hurry to the line instead of dawdling.
	// It rides on the MinRollSpeed top-up, so it only does anything when
	// MinRollSpeed>0; the boost adds along the tangent only (no lateral/normal
	// kick) and uses only + - * /, so native stays bit-identical to the wasm
	// verifier. Zero disables it — legacy courses (v1–v5/test) leave it 0 and keep
	// their byte-for-byte goldens (the boost branch is gated on >0).
	CatchupGain float64
	// RecoveryTimeS replaces the hard MinRollSpeed clamp with a SOFT recovery
	// (SP9 #58 — Vlad msg 1088: "если шар остановился во время рана (например
	// врезался в препятствие) или как то замедлился любым способом, то после
	// окончания воздействия на него он должен плавно восстанавливать скорость
	// до минимальной в течении двух секунд"). When > 0 and MinRollSpeed > 0,
	// the floor mechanic in simulate3d.go works like this:
	//   1. Each tick, if the marble's along-tangent speed DROPPED since the
	//      previous tick by more than the impulse threshold (sim-level
	//      constant pV7ImpulseDrop = 0.1 m/s — bigger than what a single
	//      gravity-along-tangent tick can subtract, so it triggers only on
	//      real collision impulses / friction kicks), recovery arms from the
	//      new (post-impact) vAlong with a fresh RecoveryTimeS-second timer.
	//   2. The effective floor for the rest of the tick is a linear ramp
	//      from RecoveryStartV → vMin over RecoveryTimeS seconds. Outside
	//      the recovery window the floor reduces to the hard vMin (i.e.
	//      v5/v6 behavior).
	// Zero disables the soft recovery — legacy courses (v1–v6/test) leave it
	// 0 and keep their byte-for-byte goldens (the recovery branch is gated
	// on >0). vertical@v7 sets it to 2.0. Uses only + - * / and compares, so
	// native stays bit-identical to the wasm verifier.
	RecoveryTimeS float64
	// Drag is a linear velocity damping applied every integration substep
	// (vertical@v15 — Vlad msgs 2329/2330/2331: real marble races stay a dense
	// pack, nobody breaks away half the track; lead changes come from the leader
	// hitting an obstacle and a rival passing). The legacy engine had NO global
	// drag — only on-contact friction — so velocity accumulated unbounded on
	// descents and a lucky-momentum marble ran away mid-track. Drag gives a
	// terminal velocity v_term ≈ g·sinθ / Drag, which CAPS the top speed and
	// bunches the field: fast marbles can't outrun the cap, the MinRollSpeed
	// floor holds the slow ones up, so the pack stays tight and an obstacle hit
	// (which drops the leader below v_term) lets the nearest rival pass. Applied
	// in World.integrate as Vel *= (1 - Drag·h) — only + - * /, so native stays
	// bit-identical to the wasm verifier. Zero disables it — legacy courses
	// (v1–v14/test) leave it 0 and keep their byte-for-byte goldens (the decay
	// is gated on >0). vertical@v15 sets it.
	Drag float64
}

// courseBuilders maps "id@version" to a builder that lays out a STATIC course
// for n marbles (same geometry every race). The real vertical@v1/v2 courses are
// authored in sub-project 2; the testChute fixture is registered here.
var courseBuilders = map[string]func(n int) Course{
	"test@v1": testChute,
}

// proceduralBuilders maps "id@version" to a builder that assembles a course from
// the race RNG, so each seed yields a different track. The draws happen inside
// SimulateCourse, on the same stream the verifier re-derives, before the spawn
// permutation and jitter — keeping the whole track provably-fair. Registered by
// course_procedural.go.
var proceduralBuilders = map[string]func(n int, rng *RNG) Course{}

// LookupCourse returns the STATIC course for id@version laid out for n marbles.
// Procedural courses are not returned here (they need the seed); use
// CourseExists to test for them and SimulateCourse to build them.
func LookupCourse(id, version string, n int) (Course, bool) {
	build, ok := courseBuilders[id+"@"+version]
	if !ok {
		return Course{}, false
	}
	return build(n), true
}

// CourseExists reports whether id@version is a known 3D course, static or
// procedural. SimulateAny uses it to route a descriptor to the 3D engine.
func CourseExists(id, version string) bool {
	key := id + "@" + version
	if _, ok := courseBuilders[key]; ok {
		return true
	}
	_, ok := proceduralBuilders[key]
	return ok
}

// testChute is a minimal sloped chute used for engine tests: a tilted floor,
// two side walls, and one bumper sphere mid-course, with the centerline running
// straight down the slope and four evenly spaced gates. It is NOT the
// production course — just a deterministic, non-degenerate fixture.
func testChute(n int) Course {
	const (
		slope    = 0.6 // drop in -Y per unit of +Z travel
		length   = 40.0
		halfW    = 2.0
		marbleR  = 0.4
		bumperR  = 1.2
		spawnGap = 1.2
	)
	// Floor plane: contains the descent direction (0,-slope,1); its upward
	// normal is (0,1,slope) normalized, passing through the origin (D=0).
	floorN := Vec3{0, 1, slope}.Normalize()

	colliders := []Collider{
		Plane{N: floorN, D: 0},                                                // sloped floor
		Plane{N: Vec3{1, 0, 0}, D: -halfW},                                    // left wall (x >= -halfW)
		Plane{N: Vec3{-1, 0, 0}, D: -halfW},                                   // right wall (x <= +halfW)
		Sphere{C0: Vec3{0, -slope * length * 0.5, length * 0.5}, R0: bumperR}, // mid bumper
	}

	centerline := NewCenterline([]Vec3{
		{0, 0, 0},
		{0, -slope * length, length},
	})

	// Spawns: a single staggered row across the top, just above the floor,
	// centred on x=0 and spaced so adjacent marbles do not overlap.
	spawns := make([]Vec3, n)
	for i := 0; i < n; i++ {
		offset := (float64(i) - float64(n-1)/2) * spawnGap
		x := clamp(offset, -(halfW - marbleR), halfW-marbleR)
		z := float64(i) * (2 * marbleR) // tiny z stagger so they queue, not stack
		y := -slope*z + marbleR + 0.2   // sit just above the sloped floor
		spawns[i] = Vec3{x, y, z}
	}

	return Course{
		Gravity:    Vec3{0, -9.8, 0},
		Colliders:  colliders,
		Centerline: centerline,
		Gates:      []float64{0.25, 0.5, 0.75, 1.0},
		Spawns:     spawns,
	}
}
