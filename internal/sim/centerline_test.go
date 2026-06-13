package sim

import (
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
)

func TestCenterlineProgressStraight(t *testing.T) {
	cl := NewCenterline([]Vec3{{0, 0, 0}, {10, 0, 0}})
	approxF(t, cl.Progress(Vec3{0, 0, 0}), 0, 1e-9)
	approxF(t, cl.Progress(Vec3{5, 0, 0}), 0.5, 1e-9)
	approxF(t, cl.Progress(Vec3{10, 0, 0}), 1, 1e-9)
	// Off the line, nearest point is the foot of the perpendicular.
	approxF(t, cl.Progress(Vec3{3, 2, 0}), 0.3, 1e-9)
	// Clamped before the start and past the end.
	approxF(t, cl.Progress(Vec3{-5, 0, 0}), 0, 1e-9)
	approxF(t, cl.Progress(Vec3{20, 0, 0}), 1, 1e-9)
}

func TestCenterlineProgressMultiSegment(t *testing.T) {
	// L-shape: 10 along X, then 10 along Y. Total length 20.
	cl := NewCenterline([]Vec3{{0, 0, 0}, {10, 0, 0}, {10, 10, 0}})
	approxF(t, cl.Progress(Vec3{10, 0, 0}), 0.5, 1e-9)  // corner at arc length 10
	approxF(t, cl.Progress(Vec3{10, 5, 0}), 0.75, 1e-9) // arc length 15
	approxF(t, cl.Progress(Vec3{10, 10, 0}), 1, 1e-9)
}

func TestCenterlineProgressMonotonic(t *testing.T) {
	cl := NewCenterline([]Vec3{{0, 0, 0}, {10, 0, 0}, {10, 10, 0}})
	prev := -1.0
	for x := 0.0; x <= 10; x += 0.5 {
		p := cl.Progress(Vec3{x, 0, 0})
		if p < prev-1e-9 {
			t.Fatalf("progress not monotonic walking along leg 1 at x=%v: %v < %v", x, p, prev)
		}
		prev = p
	}
}

func TestGateTrackerOrdering(t *testing.T) {
	// Two gates at progress 0.5 and 1.0; three marbles.
	g := newGateTracker([]float64{0.5, 1.0}, 3)
	// Step 1: marble 2 reaches 0.5 first (0.6), marble 1 at 0.4, marble 3 at 0.55.
	g.update([]float64{0.4, 0.6, 0.55})
	// Step 2: all finish; marble 1 jumps to 1.0, marble 3 to 0.9, marble 2 to 1.0.
	g.update([]float64{1.0, 0.7, 0.9})
	g.update([]float64{1.0, 1.0, 0.95})

	// Gate 0 (0.5): marbles 2 and 3 crossed in step 1 (progress 0.6 > 0.55 -> 2 then 3);
	// marble 1 crossed in step 2.
	wantGate0 := []domain.MarbleID{2, 3, 1}
	if !equalIDs(g.order[0], wantGate0) {
		t.Fatalf("gate0 order = %v, want %v", g.order[0], wantGate0)
	}
	// Gate 1 (1.0): step 2 marble 1 reaches 1.0 (only one that hit 1.0 that step);
	// step 3 marble 2 reaches 1.0. Marble 3 never reaches 1.0.
	wantGate1 := []domain.MarbleID{1, 2}
	if !equalIDs(g.order[1], wantGate1) {
		t.Fatalf("gate1 order = %v, want %v", g.order[1], wantGate1)
	}
}

func equalIDs(a, b []domain.MarbleID) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
