package sim

// segment.go is the authoring layer above the raw Collider primitives. A
// courseBuilder lets a course be described as a vertical stack of sloped floor
// segments (each a box floor flanked by two walls) with a centerline that
// threads down the middle. The real vertical@v1 course is composed with it.
//
// Determinism contract: like the rest of the sim, placement math uses only the
// + - * / sqrt op-set (via Vec3 and the frame helper below), so a course built
// here is bit-identical native vs wasm.

// Wall geometry shared by every floor segment. Walls are thin upright boxes
// flanking the floor so marbles cannot leave the track sideways.
const (
	wallHeight    = 2.5 // how far walls rise above the floor surface
	wallThickness = 0.3
)

// courseBuilder accumulates colliders and a descending centerline as floor
// segments are appended, then emits a Course.
type courseBuilder struct {
	cur     Vec3
	colls   []Collider
	centers []Vec3
	dyns    []DynamicCollider

	// tube, when set, wraps every floor segment in a continuous containment bore
	// (see Tube): the radius is the segment's floor half-width + tubeMargin, so a
	// marble can never leave the track sideways or over the top regardless of how
	// a drop/seesaw/mine flings it. Off by default, so the static v1/v2/v3 courses
	// emit no tubes and keep their golden outcomes byte-for-byte.
	tube       bool
	tubeMargin float64
}

// tubeSeamPad is how far each tube's open mouth is extended past its segment
// endpoints along the axis. Consecutive tubes share an endpoint, so extending
// both makes their spans overlap around the kink, sealing the seam an open-ended
// bore would otherwise leave there (the Tube has no end caps — see Tube). Kept
// small so the slight axis misalignment of the overlap never tugs an on-track
// marble noticeably off the next segment's line.
const tubeSeamPad = 1.0

// enableTube turns on the per-segment containment bore. margin is added to each
// segment's floor half-width to set the bore radius; keep it below a marble
// diameter so no off-floor gutter wide enough to swallow a marble can open
// between the floor edge and the bore wall.
func (b *courseBuilder) enableTube(margin float64) {
	b.tube = true
	b.tubeMargin = margin
}

// addTube wraps the span start→end in an open-ended containment bore of the given
// floor width, when tubes are enabled. Both mouths are extended by tubeSeamPad
// along the axis so adjacent segments' bores overlap at every kink, leaving no
// seam to escape through despite the open ends.
func (b *courseBuilder) addTube(start, end Vec3, width float64) {
	if !b.tube {
		return
	}
	axis := end.Sub(start)
	if axis.LenSq() > 0 {
		dir := axis.Normalize()
		start = start.Sub(dir.Scale(tubeSeamPad))
		end = end.Add(dir.Scale(tubeSeamPad))
	}
	b.colls = append(b.colls, Tube{A: start, B: end, R0: width*0.5 + b.tubeMargin})
}

// newCourseBuilder starts a course at the top point start; that point is the
// first centerline vertex.
func newCourseBuilder(start Vec3) *courseBuilder {
	return &courseBuilder{cur: start, centers: []Vec3{start}}
}

// cursor returns the current end of the built course (where the next segment
// will attach).
func (b *courseBuilder) cursor() Vec3 { return b.cur }

// addFloor appends a sloped floor box of the given length (along unit dir),
// width (across), and thickness (down), flanked by two walls, then advances the
// cursor by dir*length and records the new centerline vertex. The centerline
// runs along the floor's top surface so a marble of radius r rests at ~r above
// it.
func (b *courseBuilder) addFloor(dir Vec3, length, width, thickness float64) {
	b.addFloorOver(dir, length, width, thickness, 0)
}

// addFloorOver is addFloor with a backOverlap: the floor+walls box is extended
// backOverlap further back (in -dir) so it overlaps the previous segment,
// closing the small wedge gaps that open at a heading change where two segments
// meet (a marble at the outer edge of a bend would otherwise fall through). The
// cursor still advances by exactly length and the centerline vertex is still the
// geometric end, so progress/gates are unchanged. With backOverlap == 0 this is
// byte-identical to the original addFloor (static courses keep their golden).
func (b *courseBuilder) addFloorOver(dir Vec3, length, width, thickness, backOverlap float64) {
	dir = dir.Normalize()
	right, up := frame(dir)
	boxLen := length + backOverlap
	// Box centre sits at the midpoint of [cur - backOverlap·dir, cur + length·dir].
	mid := b.cur.Add(dir.Scale(length*0.5 - backOverlap*0.5))

	// Floor: top face flush with the centerline, so its centre sits half a
	// thickness below.
	floorCenter := mid.Sub(up.Scale(thickness * 0.5))
	b.colls = append(b.colls, Box{
		Center: floorCenter,
		Half:   Vec3{width * 0.5, thickness * 0.5, boxLen * 0.5},
		Axes:   [3]Vec3{right, up, dir},
	})

	// Two walls: inner faces at ±width/2, rising wallHeight above the floor.
	for _, sgn := range []float64{-1, 1} {
		wallCenter := mid.
			Add(right.Scale(sgn * (width*0.5 + wallThickness*0.5))).
			Add(up.Scale(wallHeight * 0.5))
		b.colls = append(b.colls, Box{
			Center: wallCenter,
			Half:   Vec3{wallThickness * 0.5, wallHeight * 0.5, boxLen * 0.5},
			Axes:   [3]Vec3{right, up, dir},
		})
	}

	start := b.cur
	b.cur = b.cur.Add(dir.Scale(length))
	b.centers = append(b.centers, b.cur)
	// Bore spans the back-overlapped extent so it overlaps the previous segment's
	// bore exactly like the floor box does, sealing the kink seam.
	b.addTube(start.Sub(dir.Scale(backOverlap)), b.cur, width)
}

// addFloorPlain appends just the sloped floor box (no flanking walls) and
// advances the cursor/centerline like addFloor. Used by arc nodes that contain
// marbles with a continuous edge rail instead of per-facet box walls (box walls
// rotated facet-to-facet leave inner notches and outer seams that trap marbles).
func (b *courseBuilder) addFloorPlain(dir Vec3, length, width, thickness float64) {
	dir = dir.Normalize()
	right, up := frame(dir)
	mid := b.cur.Add(dir.Scale(length * 0.5))
	floorCenter := mid.Sub(up.Scale(thickness * 0.5))
	b.colls = append(b.colls, Box{
		Center: floorCenter,
		Half:   Vec3{width * 0.5, thickness * 0.5, length * 0.5},
		Axes:   [3]Vec3{right, up, dir},
	})
	start := b.cur
	b.cur = b.cur.Add(dir.Scale(length))
	b.centers = append(b.centers, b.cur)
	b.addTube(start, b.cur, width)
}

// add appends a free-standing collider (bumper, divider, ramp) without touching
// the cursor or centerline.
func (b *courseBuilder) add(c Collider) { b.colls = append(b.colls, c) }

// addDynamic appends a time-varying collider (mine, barrier, seesaw, platform)
// without touching the cursor or centerline. Its per-frame render state is
// emitted into the Timeline by the sim.
func (b *courseBuilder) addDynamic(d DynamicCollider) { b.dyns = append(b.dyns, d) }

// Build finalizes the course with the given gate thresholds, spawn points and
// gravity.
func (b *courseBuilder) Build(gates []float64, spawns []Vec3, gravity Vec3) Course {
	return Course{
		Gravity:    gravity,
		Colliders:  b.colls,
		Centerline: NewCenterline(b.centers),
		Gates:      gates,
		Spawns:     spawns,
		Dynamics:   b.dyns,
	}
}

// frame returns an orthonormal basis (right, up) for a segment travelling along
// unit dir. up is kept as close to world-up as possible so floors lie flat-ish
// and walls stand upright. Uses only + - * / sqrt (no transcendentals) to stay
// determinism-safe.
func frame(dir Vec3) (right, up Vec3) {
	worldUp := Vec3{0, 1, 0}
	right = worldUp.Cross(dir)
	if right.LenSq() < 1e-12 {
		// dir is (anti)parallel to world up: choose world X as the seed instead.
		right = Vec3{1, 0, 0}.Cross(dir)
	}
	right = right.Normalize()
	up = dir.Cross(right).Normalize()
	return right, up
}
