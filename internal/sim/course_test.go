package sim

import "testing"

func TestTestChute(t *testing.T) {
	c := testChute(8)
	if len(c.Spawns) != 8 {
		t.Fatalf("spawns = %d, want 8", len(c.Spawns))
	}
	if len(c.Spawns) < 2 {
		t.Fatalf("need >= 2 spawns")
	}
	if len(c.Colliders) < 3 {
		t.Fatalf("colliders = %d, want >= 3 (floor + 2 walls)", len(c.Colliders))
	}
	// Gates strictly ascending, last gate at the finish (1.0).
	for i := 1; i < len(c.Gates); i++ {
		if c.Gates[i] <= c.Gates[i-1] {
			t.Fatalf("gates not ascending at %d: %v", i, c.Gates)
		}
	}
	if c.Gates[len(c.Gates)-1] != 1 {
		t.Fatalf("last gate = %v, want 1.0", c.Gates[len(c.Gates)-1])
	}
	// Centerline must be non-degenerate.
	if c.Centerline.Length() <= 0 {
		t.Fatalf("centerline length = %v, want > 0", c.Centerline.Length())
	}
	// Gravity points downward.
	if c.Gravity.Y >= 0 {
		t.Fatalf("gravity should be downward, got %v", c.Gravity)
	}
}

func TestLookupCourse(t *testing.T) {
	c, ok := LookupCourse("test", "v1", 6)
	if !ok {
		t.Fatalf("test@v1 should be registered")
	}
	if len(c.Spawns) != 6 {
		t.Fatalf("spawns = %d, want 6 (laid out for the requested marble count)", len(c.Spawns))
	}
	if _, ok := LookupCourse("nope", "v1", 6); ok {
		t.Fatalf("unknown course should not resolve")
	}
}
