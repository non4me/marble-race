package sim

import (
	"math"
	"testing"
)

// A courseBuilder stacks sloped floor segments top-to-bottom; the centerline it
// produces must descend monotonically and it must emit a floor + two walls per
// segment.
func TestCourseBuilderStacksDescendingFloors(t *testing.T) {
	start := Vec3{0, 10, 0}
	b := newCourseBuilder(start)
	dir := Vec3{0, -0.6, 1}.Normalize()
	b.addFloor(dir, 20, 4, 0.5)
	b.addFloor(dir, 20, 4, 0.5)

	gates := []float64{0.5, 1.0}
	spawns := []Vec3{{0, 11, 0}, {1, 11, 0}}
	gravity := Vec3{0, -9.8, 0}
	course := b.Build(gates, spawns, gravity)

	// Centerline: start + one point per addFloor, strictly descending in Y.
	if got := len(course.Centerline.pts); got != 3 {
		t.Fatalf("centerline points = %d, want 3", got)
	}
	for i := 1; i < len(course.Centerline.pts); i++ {
		if course.Centerline.pts[i].Y >= course.Centerline.pts[i-1].Y {
			t.Errorf("centerline not descending at %d: %v -> %v",
				i, course.Centerline.pts[i-1], course.Centerline.pts[i])
		}
	}
	if course.Centerline.Length() <= 0 {
		t.Errorf("centerline length = %v, want > 0", course.Centerline.Length())
	}

	// Each addFloor contributes a floor + two walls.
	if got := len(course.Colliders); got != 6 {
		t.Errorf("colliders = %d, want 6 (2 floors + 4 walls)", got)
	}

	// Build passes gates/spawns/gravity straight through.
	if len(course.Gates) != 2 || course.Gates[1] != 1.0 {
		t.Errorf("gates = %v, want [0.5 1.0]", course.Gates)
	}
	if len(course.Spawns) != 2 {
		t.Errorf("spawns = %d, want 2", len(course.Spawns))
	}
	if course.Gravity != gravity {
		t.Errorf("gravity = %v, want %v", course.Gravity, gravity)
	}
}

// With tubes disabled (the default, used by v1/v2/v3) the builder emits no Tube
// colliders — so those courses keep their golden outcomes byte-for-byte. With
// tubes enabled, every floor segment (walled OR plain) gains exactly one
// containment bore sized to its floor width plus the margin.
func TestCourseBuilderTubeFlag(t *testing.T) {
	dir := Vec3{0, -0.6, 1}.Normalize()

	off := newCourseBuilder(Vec3{0, 10, 0})
	off.addFloor(dir, 20, 4, 0.5)      // walled floor
	off.addFloorPlain(dir, 20, 4, 0.5) // plain floor (turn-style)
	for _, c := range off.colls {
		if _, ok := c.(Tube); ok {
			t.Fatalf("tube disabled: builder must emit no Tube colliders")
		}
	}

	const margin = 0.4
	on := newCourseBuilder(Vec3{0, 10, 0})
	on.enableTube(margin)
	on.addFloor(dir, 20, 6, 0.5)
	on.addFloorPlain(dir, 20, 6, 0.5)
	tubes := 0
	for _, c := range on.colls {
		tube, ok := c.(Tube)
		if !ok {
			continue
		}
		tubes++
		if want := 6*0.5 + margin; math.Abs(tube.R0-want) > 1e-9 {
			t.Errorf("tube radius = %v, want %v (half-width + margin)", tube.R0, want)
		}
	}
	if tubes != 2 {
		t.Fatalf("tube enabled: got %d Tube colliders, want one per floor segment (2)", tubes)
	}
}

// The cursor advances by exactly dir*length each segment so authors can place
// later geometry relative to where the previous segment ended.
func TestCourseBuilderCursorAdvances(t *testing.T) {
	b := newCourseBuilder(Vec3{0, 0, 0})
	dir := Vec3{0, -1, 0}
	b.addFloor(dir, 5, 4, 0.5)
	want := Vec3{0, -5, 0}
	if d := b.cursor().Sub(want).Len(); d > 1e-9 {
		t.Errorf("cursor = %v, want %v", b.cursor(), want)
	}
}

// frame must return a right-handed orthonormal basis (right, up, dir) for any
// travel direction, including near-vertical and horizontal, with no NaNs.
func TestFrameOrthonormal(t *testing.T) {
	dirs := []Vec3{
		{0, -0.6, 1},  // typical slope
		{0, -1, 0.01}, // near-vertical drop
		{0, -1, 0},    // exactly vertical (parallel to world up)
		{1, 0, 0},     // horizontal
		{0.3, -0.5, 0.8},
	}
	for _, d := range dirs {
		dir := d.Normalize()
		right, up := frame(dir)
		for _, v := range []Vec3{right, up} {
			if math.IsNaN(v.X) || math.IsNaN(v.Y) || math.IsNaN(v.Z) {
				t.Fatalf("frame(%v) produced NaN: right=%v up=%v", dir, right, up)
			}
		}
		// Unit length.
		if math.Abs(right.Len()-1) > 1e-9 || math.Abs(up.Len()-1) > 1e-9 {
			t.Errorf("frame(%v) not unit: |right|=%v |up|=%v", dir, right.Len(), up.Len())
		}
		// Mutually orthogonal.
		if math.Abs(right.Dot(up)) > 1e-9 ||
			math.Abs(right.Dot(dir)) > 1e-9 ||
			math.Abs(up.Dot(dir)) > 1e-9 {
			t.Errorf("frame(%v) not orthogonal: r·u=%v r·d=%v u·d=%v",
				dir, right.Dot(up), right.Dot(dir), up.Dot(dir))
		}
	}
}

// A floor segment must actually support a marble dropped onto its top surface:
// the marble rests at ~centerline + marbleRadius above the floor, not fall
// through it.
func TestAddFloorSupportsMarble(t *testing.T) {
	b := newCourseBuilder(Vec3{0, 0, 0})
	dir := Vec3{0, 0, 1} // flat floor along +Z
	b.addFloor(dir, 10, 4, 0.5)
	course := b.Build([]float64{1.0}, []Vec3{{0, 0, 5}}, Vec3{0, -9.8, 0})

	world := &World{
		Gravity:     course.Gravity,
		Colliders:   course.Colliders,
		Bodies:      []Body{{Pos: Vec3{0, 2, 5}}}, // drop from 2 above mid-floor
		Radius:      0.4,
		Restitution: 0.1,
		Friction:    0.01,
	}
	for i := 0; i < 600; i++ { // ~2.5s settle
		world.Step(1.0 / 240)
	}
	// Comes to rest sitting on the floor (centerline Y=0 + radius), not falling.
	if y := world.Bodies[0].Pos.Y; y < -0.5 || y > 1.0 {
		t.Errorf("marble settled at y=%v, want ~marbleRadius above floor (0..1)", y)
	}
	if math.IsNaN(world.Bodies[0].Pos.Y) {
		t.Fatal("marble position is NaN")
	}
}
