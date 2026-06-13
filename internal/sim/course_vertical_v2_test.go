package sim

import "testing"

// verticalV2 must produce a well-formed, genuinely vertical course: a rich
// collider set (nine tiers of features), five ascending gates ending at the
// finish, one spawn per marble, downward gravity, and a centerline that drops a
// long way top-to-bottom (it is the tall long-form course).
func TestVerticalV2WellFormed(t *testing.T) {
	c := verticalV2(8)

	if len(c.Colliders) < 30 {
		t.Errorf("colliders = %d, want >= 30 (twelve tiers of features)", len(c.Colliders))
	}
	if len(c.Gates) != 5 {
		t.Fatalf("gates = %d, want 5", len(c.Gates))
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
	first := c.Centerline.pts[0]
	last := c.Centerline.pts[len(c.Centerline.pts)-1]
	if drop := first.Y - last.Y; drop < 100 {
		t.Errorf("net descent = %v, want a very tall course (>= 100)", drop)
	}
}

// verticalV2 must be registered and resolvable through the public lookup.
func TestVerticalV2Registered(t *testing.T) {
	c, ok := LookupCourse("vertical", "v2", 8)
	if !ok {
		t.Fatal("vertical@v2 not registered")
	}
	if len(c.Spawns) != 8 {
		t.Errorf("looked-up spawns = %d, want 8", len(c.Spawns))
	}
}

// No two spawns may overlap (marbles must not start interpenetrating, or the
// opening frame explodes).
func TestVerticalV2SpawnsDistinct(t *testing.T) {
	c := verticalV2(8)
	const minSep = 2 * marbleRadius
	for i := 0; i < len(c.Spawns); i++ {
		for j := i + 1; j < len(c.Spawns); j++ {
			if d := c.Spawns[i].Sub(c.Spawns[j]).Len(); d < minSep {
				t.Errorf("spawns %d and %d only %v apart (< %v)", i, j, d, minSep)
			}
		}
	}
}
