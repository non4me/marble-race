package sim

import (
	"fmt"
	"reflect"
	"sort"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
)

func demoDescriptor(n int) RaceDescriptor {
	forms := make([]int, n)
	for i := range forms {
		forms[i] = (i % 5) - 2 // spread of -2..+2
	}
	return RaceDescriptor{
		TrackID:      "oval",
		TrackVersion: "v1",
		MarbleCount:  n,
		Forms:        forms,
	}
}

func TestSimulateDeterministic(t *testing.T) {
	desc := demoDescriptor(8)
	seed := mustSeed(t, "00112233445566778899aabbccddeeff")
	a, err := Simulate(desc, seed)
	if err != nil {
		t.Fatalf("Simulate: %v", err)
	}
	b, err := Simulate(desc, seed)
	if err != nil {
		t.Fatalf("Simulate: %v", err)
	}
	if !reflect.DeepEqual(a, b) {
		t.Fatal("two identical Simulate calls produced different Outcomes")
	}
}

func TestSimulateFinishIsPermutation(t *testing.T) {
	const n = 10
	out, err := Simulate(demoDescriptor(n), mustSeed(t, "cafebabe"))
	if err != nil {
		t.Fatalf("Simulate: %v", err)
	}
	if len(out.Finish) != n {
		t.Fatalf("finish has %d marbles, want %d", len(out.Finish), n)
	}
	seen := make(map[domain.MarbleID]bool, n)
	for _, m := range out.Finish {
		if m < 1 || m > n {
			t.Fatalf("marble id %d out of range 1..%d", m, n)
		}
		if seen[m] {
			t.Fatalf("marble %d appears twice in finish", m)
		}
		seen[m] = true
	}
}

func TestSimulateCheckpointsComplete(t *testing.T) {
	const n = 6
	out, err := Simulate(demoDescriptor(n), mustSeed(t, "f00dface"))
	if err != nil {
		t.Fatalf("Simulate: %v", err)
	}
	// Every checkpoint must rank all marbles exactly once.
	for c, order := range out.Checkpoints {
		if len(order) != n {
			t.Fatalf("checkpoint %d ranked %d marbles, want %d", c, len(order), n)
		}
		ids := make([]int, len(order))
		for i, m := range order {
			ids[i] = int(m)
		}
		sort.Ints(ids)
		for i, id := range ids {
			if id != i+1 {
				t.Fatalf("checkpoint %d missing marble %d (got %v)", c, i+1, ids)
			}
		}
	}
	// The final checkpoint order must equal Finish.
	if !reflect.DeepEqual(out.Checkpoints[len(out.Checkpoints)-1], out.Finish) {
		t.Fatal("final checkpoint order != Finish")
	}
}

func TestSimulateTimelineMonotonic(t *testing.T) {
	out, err := Simulate(demoDescriptor(5), mustSeed(t, "12345678"))
	if err != nil {
		t.Fatalf("Simulate: %v", err)
	}
	if len(out.Timeline) == 0 {
		t.Fatal("empty timeline")
	}
	prev := -1.0
	for i, f := range out.Timeline {
		if f.T <= prev {
			t.Fatalf("frame %d virtual time not monotonic: %v after %v", i, f.T, prev)
		}
		prev = f.T
		for j, p := range f.Positions {
			if p < 0 || p > 1 {
				t.Fatalf("frame %d marble %d position %v out of [0,1]", i, j, p)
			}
		}
	}
}

func TestSimulateDistinctSeedsDiffer(t *testing.T) {
	desc := demoDescriptor(8)
	a, _ := Simulate(desc, mustSeed(t, "1111"))
	b, _ := Simulate(desc, mustSeed(t, "2222"))
	if reflect.DeepEqual(a.Finish, b.Finish) {
		t.Fatal("different seeds produced the same finish order (suspicious)")
	}
}

// TestSimulateProducesOvertakes guards the product property that races are
// dynamic: across many seeds, lead changes between checkpoints must occur often.
// A wire-to-wire-every-race model would make the positional markets degenerate.
func TestSimulateProducesOvertakes(t *testing.T) {
	const trials = 50
	racesWithLeadChange := 0
	for s := 0; s < trials; s++ {
		seed := mustSeed(t, fmt.Sprintf("%08x", s*2654435761&0xffffffff))
		out, err := Simulate(demoDescriptor(8), seed)
		if err != nil {
			t.Fatalf("Simulate: %v", err)
		}
		// A lead change = the leader at some checkpoint differs from CP1's leader.
		firstLeader := out.Checkpoints[0][0]
		for c := 1; c < len(out.Checkpoints); c++ {
			if out.Checkpoints[c][0] != firstLeader {
				racesWithLeadChange++
				break
			}
		}
	}
	// Demand lead changes in a meaningful fraction of races.
	if racesWithLeadChange < trials/5 {
		t.Fatalf("only %d/%d races had a lead change — motion model is too deterministic", racesWithLeadChange, trials)
	}
}

func TestSimulateValidation(t *testing.T) {
	cases := []struct {
		name string
		desc RaceDescriptor
	}{
		{"unknown track", RaceDescriptor{TrackID: "nope", TrackVersion: "v1", MarbleCount: 4, Forms: []int{0, 0, 0, 0}}},
		{"too few marbles", RaceDescriptor{TrackID: "oval", TrackVersion: "v1", MarbleCount: 1, Forms: []int{0}}},
		{"forms mismatch", RaceDescriptor{TrackID: "oval", TrackVersion: "v1", MarbleCount: 4, Forms: []int{0, 0}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := Simulate(tc.desc, mustSeed(t, "abcd")); err == nil {
				t.Fatal("expected error, got nil")
			}
		})
	}
}
