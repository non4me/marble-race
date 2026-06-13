package sim

// course_vertical.go authors the production marble-run, vertical@v1: a tall
// top-to-bottom gravity descent built from four sloped floor segments with
// drama features layered on as analytic colliders.
//
// Top to bottom the marble sees:
//  1. a wide drop chute (marbles spread out and accelerate),
//  2. a funnel — two converging rails squeeze the field into a tight throat,
//  3. a bumper field — staggered spheres scatter the bunched marbles,
//  4. a branch — a central divider splits the lane; one side carries an extra
//     bumper so the two paths run at different speeds (the lead-change engine),
//  5. a wide finish basin where the lanes merge to the line.
//
// All floors share one width so a marble can never roll off a ledge during a
// width change; narrowing is done with rails/dividers, not by shrinking floors.
// Every placement uses only the + - * / sqrt op-set (Vec3 + frame), so the
// course is bit-identical native vs wasm.

func init() { courseBuilders["vertical@v1"] = verticalV1 }

// vertical@v1 geometry constants. Changing any of these changes every outcome
// and requires a version bump (vertical@v2).
const (
	vTop         = 40.0 // world Y of the start (top) of the course
	vFloorWidth  = 9.0  // shared floor width across all segments
	vFloorThick  = 1.0
	vThroatHalf  = 2.5 // funnel exit half-width (wide enough the field never jams)
	vRailRadius  = 0.6
	vBumperR     = 0.9
	vSpawnSpread = 7.0 // total lateral spread of the starting row (r=0.4 default ball; v4 spawns wider via pV4SpawnSpread)
)

func verticalV1(n int) Course {
	gravity := Vec3{0, -9.8, 0}
	b := newCourseBuilder(Vec3{0, vTop, 0})

	// --- Segment A: wide drop chute ---
	dirA := Vec3{0, -0.85, 1}.Normalize()
	rA, upA := frame(dirA)
	aStart := b.cursor()
	b.addFloor(dirA, 16, vFloorWidth, vFloorThick)

	// --- Segment B: funnel throat ---
	dirB := Vec3{0, -0.8, 1}.Normalize()
	rB, upB := frame(dirB)
	bStart := b.cursor()
	b.addFloor(dirB, 12, vFloorWidth, vFloorThick)
	// Two converging rails: from ±4 wide at the top to ±vThroatHalf at the
	// bottom, lifted onto the floor so they protrude as a guide.
	leftTop := bStart.Add(dirB.Scale(1)).Add(rB.Scale(-4.2)).Add(upB.Scale(0.5))
	leftBot := bStart.Add(dirB.Scale(11)).Add(rB.Scale(-vThroatHalf)).Add(upB.Scale(0.5))
	rightTop := bStart.Add(dirB.Scale(1)).Add(rB.Scale(4.2)).Add(upB.Scale(0.5))
	rightBot := bStart.Add(dirB.Scale(11)).Add(rB.Scale(vThroatHalf)).Add(upB.Scale(0.5))
	b.add(Capsule{A: leftTop, B: leftBot, R0: vRailRadius})
	b.add(Capsule{A: rightTop, B: rightBot, R0: vRailRadius})

	// --- Segment C: bumper field + branch ---
	dirC := Vec3{0, -0.75, 1}.Normalize()
	rC, upC := frame(dirC)
	cStart := b.cursor()
	b.addFloor(dirC, 14, vFloorWidth, vFloorThick)
	// Three staggered bumpers scatter the throat-bunched field.
	b.add(Sphere{C0: cStart.Add(dirC.Scale(2)).Add(rC.Scale(-0.8)), R0: vBumperR})
	b.add(Sphere{C0: cStart.Add(dirC.Scale(5)).Add(rC.Scale(0.8)), R0: vBumperR})
	b.add(Sphere{C0: cStart.Add(dirC.Scale(8)), R0: vBumperR}) // centre splitter
	// Central divider rail for the lower half of the segment, forking the field
	// into a wide and a narrow lane. It is offset off-centre (toward +x) so the
	// two lanes have different widths: the narrow lane bunches and slows marbles
	// while the wide lane runs free, so which side a marble falls to (a
	// seed-driven outcome) decides who leads at the merge — drama without a
	// pinch pocket. Both lanes stay wide enough that nothing jams.
	divOff := 1.3 // divider centre x; left lane ~5.8 wide, right lane ~3.2 wide
	divTop := cStart.Add(dirC.Scale(8.5)).Add(rC.Scale(divOff)).Add(upC.Scale(0.8))
	divBot := cStart.Add(dirC.Scale(14)).Add(rC.Scale(divOff)).Add(upC.Scale(0.8))
	b.add(Capsule{A: divTop, B: divBot, R0: 0.4})

	// --- Segment D: finish basin (lanes merge) ---
	dirD := Vec3{0, -0.65, 1}.Normalize()
	b.addFloor(dirD, 12, vFloorWidth, vFloorThick)

	// Spawns: one staggered row across the top of the drop chute.
	spawns := make([]Vec3, n)
	for i := 0; i < n; i++ {
		var side float64
		if n > 1 {
			side = (float64(i)/float64(n-1) - 0.5) * vSpawnSpread
		}
		along := float64(i) * 0.45 // small queue stagger so they don't stack
		spawns[i] = aStart.
			Add(dirA.Scale(along)).
			Add(rA.Scale(side)).
			Add(upA.Scale(0.6))
	}

	return b.Build([]float64{0.3, 0.55, 0.8, 1.0}, spawns, gravity)
}
