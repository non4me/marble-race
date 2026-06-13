package markets

import (
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/sim"
)

func cpOutcome() sim.Outcome {
	return sim.Outcome{
		Finish: []domain.MarbleID{2, 1, 3},
		Checkpoints: [][]domain.MarbleID{
			{3, 1, 2}, // CP index 0: marble 3 leads
			{1, 2, 3}, // CP index 1: marble 1 leads (halfway)
			{1, 3, 2}, // CP index 2
			{2, 1, 3}, // finish
		},
	}
}

func TestCheckpointLeaderResolvesAtItsIndex(t *testing.T) {
	m := CheckpointLeader{Index: 1}
	if m.Kind() != InRunning {
		t.Fatalf("kind = %q, want IN_RUNNING", m.Kind())
	}
	out := cpOutcome()

	win := domain.Selection{Market: "CHECKPOINT_LEADER", Outcome: "marble_1"}
	if r, err := m.Resolve(win, out); err != nil || r != Win {
		t.Fatalf("marble_1 leads CP1 (index 1): got r=%v err=%v, want Win", r, err)
	}
	lose := domain.Selection{Market: "CHECKPOINT_LEADER", Outcome: "marble_3"}
	if r, err := m.Resolve(lose, out); err != nil || r != Loss {
		t.Fatalf("marble_3 does not lead CP index 1: got r=%v err=%v, want Loss", r, err)
	}
}

func TestCheckpointLeaderDifferentIndexDifferentLeader(t *testing.T) {
	out := cpOutcome()
	// marble_3 leads checkpoint index 0 but not index 1.
	sel := domain.Selection{Market: "CHECKPOINT_LEADER", Outcome: "marble_3"}
	if r, _ := (CheckpointLeader{Index: 0}).Resolve(sel, out); r != Win {
		t.Fatalf("marble_3 leads CP index 0, want Win")
	}
	if r, _ := (CheckpointLeader{Index: 1}).Resolve(sel, out); r != Loss {
		t.Fatalf("marble_3 does not lead CP index 1, want Loss")
	}
}

func TestCheckpointLeaderIndexOutOfRangeErrors(t *testing.T) {
	out := cpOutcome()
	sel := domain.Selection{Market: "CHECKPOINT_LEADER", Outcome: "marble_1"}
	if _, err := (CheckpointLeader{Index: 9}).Resolve(sel, out); err == nil {
		t.Fatal("out-of-range checkpoint index should error (so the bet voids, not loses)")
	}
}

func TestCatalogKindOf(t *testing.T) {
	c := NewCatalog(Winner{}, CheckpointLeader{Index: 1})
	if k, ok := c.KindOf("WINNER"); !ok || k != PreRace {
		t.Fatalf("WINNER kind = %v ok=%v, want PRE_RACE", k, ok)
	}
	if k, ok := c.KindOf("CHECKPOINT_LEADER"); !ok || k != InRunning {
		t.Fatalf("CHECKPOINT_LEADER kind = %v ok=%v, want IN_RUNNING", k, ok)
	}
	if _, ok := c.KindOf("NOPE"); ok {
		t.Fatal("unknown market should not resolve a kind")
	}
}
