package sim

import (
	"reflect"
	"sort"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
)

func chuteDescriptor(n int) RaceDescriptor {
	forms := make([]int, n)
	for i := range forms {
		forms[i] = (i % 5) - 2
	}
	return RaceDescriptor{
		TrackID:      "test",
		TrackVersion: "v1",
		MarbleCount:  n,
		Forms:        forms,
	}
}

func TestSimulateCourseDeterministic(t *testing.T) {
	desc := chuteDescriptor(8)
	seed := mustSeed(t, "00112233445566778899aabbccddeeff")
	a, err := SimulateCourse(desc, seed)
	if err != nil {
		t.Fatalf("SimulateCourse: %v", err)
	}
	b, err := SimulateCourse(desc, seed)
	if err != nil {
		t.Fatalf("SimulateCourse: %v", err)
	}
	if !reflect.DeepEqual(a, b) {
		t.Fatal("two identical SimulateCourse calls produced different Outcomes")
	}
}

func TestSimulateCoursePermutationAndCheckpoints(t *testing.T) {
	const n = 8
	out, err := SimulateCourse(chuteDescriptor(n), mustSeed(t, "cafebabe"))
	if err != nil {
		t.Fatalf("SimulateCourse: %v", err)
	}
	// Every checkpoint (gate) ranks all marbles exactly once.
	for c, order := range out.Checkpoints {
		ids := make([]int, len(order))
		for i, m := range order {
			ids[i] = int(m)
		}
		sort.Ints(ids)
		if len(ids) != n {
			t.Fatalf("checkpoint %d ranked %d marbles, want %d", c, len(ids), n)
		}
		for i, id := range ids {
			if id != i+1 {
				t.Fatalf("checkpoint %d not a permutation: %v", c, ids)
			}
		}
	}
	if !reflect.DeepEqual(out.Checkpoints[len(out.Checkpoints)-1], out.Finish) {
		t.Fatal("final checkpoint order != Finish")
	}
}

func TestSimulateCourseFramesValid(t *testing.T) {
	const n = 6
	out, err := SimulateCourse(chuteDescriptor(n), mustSeed(t, "f00dface"))
	if err != nil {
		t.Fatalf("SimulateCourse: %v", err)
	}
	if len(out.Timeline) == 0 {
		t.Fatal("empty timeline")
	}
	prevT := -1.0
	for i, f := range out.Timeline {
		if f.T <= prevT {
			t.Fatalf("frame %d time not monotonic: %v after %v", i, f.T, prevT)
		}
		prevT = f.T
		if len(f.Positions) != n || len(f.Points) != n {
			t.Fatalf("frame %d: positions=%d points=%d, want %d each", i, len(f.Positions), len(f.Points), n)
		}
		// Instantaneous positions are bounded; they MAY dip on a knockback —
		// the monotonic ranking channel is maxProg, asserted via Checkpoints.
		for _, p := range f.Positions {
			if p < 0 || p > 1 {
				t.Fatalf("frame %d position %v out of [0,1]", i, p)
			}
		}
	}
	// The race must actually complete: by the last frame the leader is at or
	// near the finish.
	last := out.Timeline[len(out.Timeline)-1]
	leader := 0.0
	for _, p := range last.Positions {
		if p > leader {
			leader = p
		}
	}
	if leader < 0.9 {
		t.Fatalf("race did not progress to the finish: final leader at %v", leader)
	}
}

func TestSimulateCourseDistinctSeedsDiffer(t *testing.T) {
	desc := chuteDescriptor(8)
	seeds := []string{"1111", "2222", "3333", "4444", "5555"}
	finishes := make(map[string]bool)
	for _, s := range seeds {
		out, err := SimulateCourse(desc, mustSeed(t, s))
		if err != nil {
			t.Fatalf("SimulateCourse: %v", err)
		}
		finishes[finishKey(out.Finish)] = true
	}
	if len(finishes) < 2 {
		t.Fatalf("expected different finish orders across seeds, got %d distinct", len(finishes))
	}
}

// TestSimulateCourseFinishedMarblesStayOnCourse guards against finished marbles
// continuing to integrate under gravity and falling off the end of the course
// into the void (which sent the renderer's chase camera into empty black space
// at SETTLED). Once a marble crosses the final gate its rendered position must
// freeze at the finish, so no frame may report a marble far below the course.
func TestSimulateCourseFinishedMarblesStayOnCourse(t *testing.T) {
	desc := RaceDescriptor{
		TrackID:      "vertical",
		TrackVersion: "v1",
		MarbleCount:  8,
		Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
	}
	out, err := SimulateCourse(desc, mustSeed(t, "0123456789abcdeffedcba9876543210"))
	if err != nil {
		t.Fatalf("SimulateCourse: %v", err)
	}
	// The vertical course spans y in [7.2, 40.5]; a marble at rest at the finish
	// sits near y=7. A floor of -5 leaves room for bounce/radius while decisively
	// catching the old void-fall (observed y ~ -365).
	const floorY = -5.0
	for fi, f := range out.Timeline {
		for mi, p := range f.Points {
			if p[1] < floorY {
				t.Fatalf("frame %d marble %d fell below course: y=%.1f (floor %.1f)", fi, mi+1, p[1], floorY)
			}
		}
	}
}

func finishKey(f []domain.MarbleID) string {
	b := make([]byte, 0, len(f))
	for _, m := range f {
		b = append(b, byte(m))
	}
	return string(b)
}
