package sim

import "testing"

// verticalV1 must produce a well-formed, genuinely vertical course: a real
// collider set, four ascending gates ending at the finish, one spawn per
// marble, downward gravity, and a centerline that drops a long way top-to-bottom.
func TestVerticalV1WellFormed(t *testing.T) {
	c := verticalV1(8)

	if len(c.Colliders) < 5 {
		t.Errorf("colliders = %d, want >= 5", len(c.Colliders))
	}
	if len(c.Gates) != 4 {
		t.Fatalf("gates = %d, want 4", len(c.Gates))
	}
	for i := 1; i < len(c.Gates); i++ {
		if c.Gates[i] <= c.Gates[i-1] {
			t.Errorf("gates not ascending: %v", c.Gates)
		}
	}
	if c.Gates[len(c.Gates)-1] != 1.0 {
		t.Errorf("last gate = %v, want 1.0", c.Gates[len(c.Gates)-1])
	}
	if len(c.Spawns) != 8 {
		t.Errorf("spawns = %d, want 8", len(c.Spawns))
	}
	if c.Gravity.Y >= 0 {
		t.Errorf("gravity.Y = %v, want < 0", c.Gravity.Y)
	}
	if c.Centerline.Length() <= 0 {
		t.Errorf("centerline length = %v, want > 0", c.Centerline.Length())
	}
	first := c.Centerline.pts[0]
	last := c.Centerline.pts[len(c.Centerline.pts)-1]
	if drop := first.Y - last.Y; drop < 20 {
		t.Errorf("net descent = %v, want a tall course (>= 20)", drop)
	}
}

// verticalV1 must be registered and resolvable through the public lookup.
func TestVerticalV1Registered(t *testing.T) {
	c, ok := LookupCourse("vertical", "v1", 8)
	if !ok {
		t.Fatal("vertical@v1 not registered")
	}
	if len(c.Spawns) != 8 {
		t.Errorf("looked-up spawns = %d, want 8", len(c.Spawns))
	}
}

// No two spawns may overlap (marbles must not start interpenetrating, or the
// opening frame explodes).
func TestVerticalV1SpawnsDistinct(t *testing.T) {
	c := verticalV1(8)
	const minSep = 2 * marbleRadius
	for i := 0; i < len(c.Spawns); i++ {
		for j := i + 1; j < len(c.Spawns); j++ {
			if d := c.Spawns[i].Sub(c.Spawns[j]).Len(); d < minSep {
				t.Errorf("spawns %d and %d only %v apart (< %v)", i, j, d, minSep)
			}
		}
	}
}
