package sim

import (
	"math"
	"testing"
)

func tl() []Frame {
	return []Frame{
		{T: 0, Positions: []float64{0, 0, 0}},
		{T: 1, Positions: []float64{0.2, 0.1, 0.5}},
		{T: 2, Positions: []float64{0.6, 0.3, 1.0}},
	}
}

func approx(a, b float64) bool { return math.Abs(a-b) < 1e-9 }

func TestPositionsAt_Interpolates(t *testing.T) {
	got := PositionsAt(tl(), 0.5) // halfway between frame 0 and 1
	want := []float64{0.1, 0.05, 0.25}
	for i := range want {
		if !approx(got[i], want[i]) {
			t.Fatalf("at 0.5 idx %d = %v, want %v", i, got[i], want[i])
		}
	}
}

func TestPositionsAt_ClampsEnds(t *testing.T) {
	if got := PositionsAt(tl(), -5); !approx(got[2], 0) {
		t.Fatalf("before start should clamp to first frame, got %v", got)
	}
	if got := PositionsAt(tl(), 99); !approx(got[2], 1.0) {
		t.Fatalf("after end should clamp to last frame, got %v", got)
	}
}

func TestPositionsAt_OnFrameBoundary(t *testing.T) {
	got := PositionsAt(tl(), 1)
	if !approx(got[0], 0.2) || !approx(got[2], 0.5) {
		t.Fatalf("at exact frame T=1 = %v, want frame-1 values", got)
	}
}

func TestPositionsAt_EmptyTimeline(t *testing.T) {
	if got := PositionsAt(nil, 1); got != nil {
		t.Fatalf("empty timeline = %v, want nil", got)
	}
}

func TestCheckpointCrossTime_FirstReach(t *testing.T) {
	// Leader (idx 2) hits 0.5 exactly at T=1.
	if got := CheckpointCrossTime(tl(), 0.5); !approx(got, 1) {
		t.Fatalf("cross 0.5 = %v, want 1", got)
	}
	// 1.0 first reached at T=2.
	if got := CheckpointCrossTime(tl(), 1.0); !approx(got, 2) {
		t.Fatalf("cross 1.0 = %v, want 2", got)
	}
}

func TestCheckpointCrossTime_NeverReached(t *testing.T) {
	// Nobody reaches 2.0 → falls back to the timeline's end.
	if got := CheckpointCrossTime(tl(), 2.0); !approx(got, 2) {
		t.Fatalf("unreachable position = %v, want last frame T=2", got)
	}
}

func TestTimelineDuration(t *testing.T) {
	if got := TimelineDuration(tl()); !approx(got, 2) {
		t.Fatalf("duration = %v, want 2", got)
	}
	if got := TimelineDuration(nil); got != 0 {
		t.Fatalf("empty duration = %v, want 0", got)
	}
}
