package sim

// course_vertical_v2.go authors vertical@v2: a much longer top-to-bottom
// descent than v1, built from the same wall-flanked floor segments so marbles
// can never leave the track sideways. v1 packed four features into a ~20 s
// descent; v2 chains twelve tiers of drama into a ~85 s run so the race plays
// out at natural marble speed over a watchable minute-plus (v1 was over in ~10 s
// of wall-clock once compressed into the RACING window).
//
// Same determinism contract as v1: every placement uses only the + - * / sqrt
// op-set (via Vec3 + frame), so the course is bit-identical native vs wasm.
//
// Top to bottom the field sees: a wide drop chute, then three repeats of
// funnel -> bumper field -> branch (each a lead-change engine), with recovery
// runouts between, ending in a finish basin where the lanes merge to the line.

func init() { courseBuilders["vertical@v2"] = verticalV2 }

// vertical@v2 geometry constants. Changing any of these changes every outcome
// and requires a version bump (vertical@v3).
const (
	vTop2 = 150.0 // world Y of the start; far higher than v1 to fit twelve tiers
)

func verticalV2(n int) Course {
	gravity := Vec3{0, -9.8, 0}
	b := newCourseBuilder(Vec3{0, vTop2, 0})

	// --- feature helpers (operate in the current segment's local frame) ---

	// addFunnel lays two converging guide rails from ±topHalf down to ±botHalf,
	// lifted onto the floor so they squeeze the field toward the centre.
	addFunnel := func(start, dir Vec3, length, topHalf, botHalf float64) {
		r, up := frame(dir)
		lt := start.Add(dir.Scale(1)).Add(r.Scale(-topHalf)).Add(up.Scale(0.5))
		lb := start.Add(dir.Scale(length - 1)).Add(r.Scale(-botHalf)).Add(up.Scale(0.5))
		rt := start.Add(dir.Scale(1)).Add(r.Scale(topHalf)).Add(up.Scale(0.5))
		rb := start.Add(dir.Scale(length - 1)).Add(r.Scale(botHalf)).Add(up.Scale(0.5))
		b.add(Capsule{A: lt, B: lb, R0: vRailRadius})
		b.add(Capsule{A: rt, B: rb, R0: vRailRadius})
	}

	// addBumpers scatters spheres at the given (along, side) offsets from start.
	addBumpers := func(start, dir Vec3, offs [][2]float64) {
		r, _ := frame(dir)
		for _, o := range offs {
			b.add(Sphere{C0: start.Add(dir.Scale(o[0])).Add(r.Scale(o[1])), R0: vBumperR})
		}
	}

	// addDivider drops a central divider rail forking the lane into a wide and a
	// narrow side; which side a marble falls to (seed-driven) decides who leads
	// at the merge. Offset off-centre so the two lanes run at different speeds.
	addDivider := func(start, dir Vec3, from, to, off float64) {
		r, up := frame(dir)
		a := start.Add(dir.Scale(from)).Add(r.Scale(off)).Add(up.Scale(0.8))
		c := start.Add(dir.Scale(to)).Add(r.Scale(off)).Add(up.Scale(0.8))
		b.add(Capsule{A: a, B: c, R0: 0.4})
	}

	// dirTop is reused for the spawn frame below.
	dirTop := Vec3{0, -0.7, 1}.Normalize()

	// Slopes are kept in a steady 0.60-0.70 band the whole way down: steep
	// enough that gravity always beats friction (no stall traps — gentler lower
	// tiers were jamming marbles against the guard), shallow enough that the
	// 190-unit path still takes ~70 s rather than a 20 s plunge.

	// --- Tier 1: wide drop chute (marbles spread out and accelerate) ---
	aStart := b.cursor()
	b.addFloor(dirTop, 20, vFloorWidth, vFloorThick)

	// --- Tier 2: funnel throat ---
	s := b.cursor()
	dir := Vec3{0, -0.66, 1}.Normalize()
	b.addFloor(dir, 20, vFloorWidth, vFloorThick)
	addFunnel(s, dir, 20, 4.2, vThroatHalf)

	// --- Tier 3: bumper field (scatter the throat-bunched field) ---
	s = b.cursor()
	dir = Vec3{0, -0.64, 1}.Normalize()
	b.addFloor(dir, 22, vFloorWidth, vFloorThick)
	addBumpers(s, dir, [][2]float64{{4, -0.9}, {8, 0.9}, {11, 0}, {15, -0.9}, {19, 0.9}})

	// --- Tier 4: branch (lead-change engine) ---
	s = b.cursor()
	dir = Vec3{0, -0.64, 1}.Normalize()
	b.addFloor(dir, 22, vFloorWidth, vFloorThick)
	addBumpers(s, dir, [][2]float64{{5, 0.8}, {10, -0.8}})
	addDivider(s, dir, 11, 21, 1.3)

	// --- Tier 5: second funnel ---
	s = b.cursor()
	dir = Vec3{0, -0.63, 1}.Normalize()
	b.addFloor(dir, 20, vFloorWidth, vFloorThick)
	addFunnel(s, dir, 20, 4.2, vThroatHalf)

	// --- Tier 6: denser bumper field ---
	s = b.cursor()
	dir = Vec3{0, -0.62, 1}.Normalize()
	b.addFloor(dir, 22, vFloorWidth, vFloorThick)
	addBumpers(s, dir, [][2]float64{{4, -1.2}, {7, 1.2}, {10, 0}, {13, -1.2}, {16, 1.2}, {19, 0}})

	// --- Tier 7: second branch (offset the other way) ---
	s = b.cursor()
	dir = Vec3{0, -0.62, 1}.Normalize()
	b.addFloor(dir, 22, vFloorWidth, vFloorThick)
	addDivider(s, dir, 4, 17, -1.3)
	addBumpers(s, dir, [][2]float64{{10, 1.0}})

	// --- Tier 8: recovery runout (marbles regroup, pace settles) ---
	s = b.cursor()
	dir = Vec3{0, -0.61, 1}.Normalize()
	b.addFloor(dir, 22, vFloorWidth, vFloorThick)
	addBumpers(s, dir, [][2]float64{{7, -0.8}, {14, 0.8}})

	// --- Tier 9: third funnel (re-bunch for a late shake-up) ---
	s = b.cursor()
	dir = Vec3{0, -0.61, 1}.Normalize()
	b.addFloor(dir, 20, vFloorWidth, vFloorThick)
	addFunnel(s, dir, 20, 4.2, vThroatHalf)

	// --- Tier 10: third bumper field ---
	s = b.cursor()
	dir = Vec3{0, -0.6, 1}.Normalize()
	b.addFloor(dir, 22, vFloorWidth, vFloorThick)
	addBumpers(s, dir, [][2]float64{{4, 1.0}, {7, -1.0}, {11, 0}, {14, 1.0}, {18, -1.0}})

	// --- Tier 11: third branch (last lead-change chance) ---
	s = b.cursor()
	dir = Vec3{0, -0.6, 1}.Normalize()
	b.addFloor(dir, 22, vFloorWidth, vFloorThick)
	addDivider(s, dir, 4, 17, 1.3)
	addBumpers(s, dir, [][2]float64{{10, -1.0}})

	// --- Tier 12: finish basin (lanes merge to the line) ---
	dir = Vec3{0, -0.6, 1}.Normalize()
	b.addFloor(dir, 20, vFloorWidth, vFloorThick)

	// Spawns: one staggered row across the top of the drop chute.
	spawns := make([]Vec3, n)
	rA, upA := frame(dirTop)
	for i := 0; i < n; i++ {
		var side float64
		if n > 1 {
			side = (float64(i)/float64(n-1) - 0.5) * vSpawnSpread
		}
		along := float64(i) * 0.45 // small queue stagger so they don't stack
		spawns[i] = aStart.
			Add(dirTop.Scale(along)).
			Add(rA.Scale(side)).
			Add(upA.Scale(0.6))
	}

	return b.Build([]float64{0.2, 0.4, 0.6, 0.8, 1.0}, spawns, gravity)
}
