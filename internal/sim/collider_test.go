package sim

import (
	"math"
	"testing"
)

// approxVec compares vectors with a small tolerance (colliders use sqrt, so
// results are not always exactly representable).
func approxVec(t *testing.T, got, want Vec3, tol float64) {
	t.Helper()
	if math.Abs(got.X-want.X) > tol || math.Abs(got.Y-want.Y) > tol || math.Abs(got.Z-want.Z) > tol {
		t.Fatalf("vec = %v, want %v (tol %g)", got, want, tol)
	}
}

func approxF(t *testing.T, got, want, tol float64) {
	t.Helper()
	if math.Abs(got-want) > tol {
		t.Fatalf("scalar = %v, want %v (tol %g)", got, want, tol)
	}
}

func TestPlaneContact(t *testing.T) {
	ground := Plane{N: Vec3{0, 1, 0}, D: 0}
	// Sphere resting well above the plane: no contact.
	if _, _, hit := ground.Contact(Vec3{0, 2, 0}, 1); hit {
		t.Fatalf("sphere above plane should not contact")
	}
	// Sphere penetrating: centre 0.5 above ground, radius 1 -> depth 0.5.
	n, depth, hit := ground.Contact(Vec3{0, 0.5, 0}, 1)
	if !hit {
		t.Fatalf("penetrating sphere should contact")
	}
	approxVec(t, n, Vec3{0, 1, 0}, 1e-9)
	approxF(t, depth, 0.5, 1e-9)
}

func TestSphereContact(t *testing.T) {
	bump := Sphere{C0: Vec3{0, 0, 0}, R0: 1}
	if _, _, hit := bump.Contact(Vec3{3, 0, 0}, 1); hit {
		t.Fatalf("far sphere should not contact")
	}
	n, depth, hit := bump.Contact(Vec3{1.5, 0, 0}, 1)
	if !hit {
		t.Fatalf("overlapping spheres should contact")
	}
	approxVec(t, n, Vec3{1, 0, 0}, 1e-9)
	approxF(t, depth, 0.5, 1e-9) // (1+1) - 1.5
}

func TestTubeContact(t *testing.T) {
	// A horizontal tube of inner radius 5 around the x-axis from x=0 to x=10.
	tube := Tube{A: Vec3{0, 0, 0}, B: Vec3{10, 0, 0}, R0: 5}

	// A marble well inside the bore is unconstrained: its surface (centre 2 off
	// the axis + r=1 = 3) is short of the 5 inner radius -> no contact.
	if _, _, hit := tube.Contact(Vec3{5, 2, 0}, 1); hit {
		t.Fatalf("marble inside the bore should not contact the tube wall")
	}

	// A marble whose surface passes the inner radius is pushed back INWARD
	// (toward the axis). Centre 4.5 off the axis + r=1 = 5.5 > 5 -> pen 0.5,
	// normal points toward the axis (-y here).
	n, depth, hit := tube.Contact(Vec3{5, 4.5, 0}, 1)
	if !hit {
		t.Fatalf("marble reaching the tube wall should contact")
	}
	approxVec(t, n, Vec3{0, -1, 0}, 1e-9)
	approxF(t, depth, 0.5, 1e-9) // (4.5 + 1) - 5

	// Containment guarantee: a marble pushed out by depth along the inward
	// normal lands with its surface exactly on the wall (centre 4.0, +r = 5.0).
	pushed := Vec3{5, 4.5, 0}.Add(n.Scale(depth))
	approxVec(t, pushed, Vec3{5, 4, 0}, 1e-9)

	// The mouths are OPEN (no end caps). A marble that projects past an endpoint
	// gets no inward push, so it flows straight out into the next segment's bore
	// rather than being trapped against a concave spherical cap. (The cap version
	// pinned the whole field at every kink — see Tube's doc comment.)
	if _, _, hit := tube.Contact(Vec3{11, 4.5, 0}, 1); hit {
		t.Fatalf("marble past the open mouth (x=11 > 10) must not contact the wall")
	}
	if _, _, hit := tube.Contact(Vec3{-1, 4.5, 0}, 1); hit {
		t.Fatalf("marble before the open mouth (x=-1 < 0) must not contact the wall")
	}
	// At exactly an endpoint (t==1) the lateral wall is still active.
	if _, _, hit := tube.Contact(Vec3{10, 4.5, 0}, 1); !hit {
		t.Fatalf("marble at the endpoint plane reaching the wall should still contact")
	}
}

func TestCapsuleContact(t *testing.T) {
	rail := Capsule{A: Vec3{0, 0, 0}, B: Vec3{10, 0, 0}, R0: 1}
	// Over the middle of the segment, just above: nearest point {5,0,0}.
	n, depth, hit := rail.Contact(Vec3{5, 1.5, 0}, 1)
	if !hit {
		t.Fatalf("sphere over capsule body should contact")
	}
	approxVec(t, n, Vec3{0, 1, 0}, 1e-9)
	approxF(t, depth, 0.5, 1e-9)
	// Beyond the end cap, far enough away: no contact (clamped to endpoint A).
	if _, _, hit := rail.Contact(Vec3{-2, 1.5, 0}, 1); hit {
		t.Fatalf("sphere past the end cap (dist 2.5) should not contact")
	}
	// Right at end cap A, just above it: contact (clamped to A).
	if _, _, hit := rail.Contact(Vec3{0, 1.5, 0}, 1); !hit {
		t.Fatalf("sphere over end cap should contact")
	}
}

func TestBoxContact(t *testing.T) {
	box := Box{
		Center: Vec3{0, 0, 0},
		Half:   Vec3{1, 1, 1},
		Axes:   [3]Vec3{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}},
	}
	if _, _, hit := box.Contact(Vec3{3, 0, 0}, 1); hit {
		t.Fatalf("far sphere should not contact box")
	}
	// Approaching the +X face: closest point {1,0,0}, delta {0.5,0,0}.
	n, depth, hit := box.Contact(Vec3{1.5, 0, 0}, 1)
	if !hit {
		t.Fatalf("sphere near box face should contact")
	}
	approxVec(t, n, Vec3{1, 0, 0}, 1e-9)
	approxF(t, depth, 0.5, 1e-9)
}

// TestColliderInterface ensures every primitive satisfies Collider.
func TestColliderInterface(t *testing.T) {
	var _ Collider = Plane{N: Vec3{0, 1, 0}}
	var _ Collider = Sphere{R0: 1}
	var _ Collider = Capsule{B: Vec3{1, 0, 0}, R0: 1}
	var _ Collider = Box{Half: Vec3{1, 1, 1}, Axes: [3]Vec3{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}}
}
