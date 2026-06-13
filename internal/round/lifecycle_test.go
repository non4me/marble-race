package round

import (
	"testing"

	"github.com/vt/marble-race-betting/internal/bus"
	"github.com/vt/marble-race-betting/internal/sim"
)

func testDescriptor() sim.RaceDescriptor {
	return sim.RaceDescriptor{
		TrackID:      "oval",
		TrackVersion: "v1",
		MarbleCount:  8,
		Forms:        []int{2, -1, 0, 1, -2, 0, 2, -1},
	}
}

func TestRoundManualCycle(t *testing.T) {
	b := bus.New(32)
	events := b.Subscribe(EvRoundStateChanged)

	r, err := NewRound("r1", testDescriptor(), b)
	if err != nil {
		t.Fatalf("NewRound: %v", err)
	}
	if r.State != StateScheduled {
		t.Fatalf("initial state %s, want SCHEDULED", r.State)
	}
	if r.Commit == "" {
		t.Fatal("commit must be published at creation")
	}

	want := []State{StateBettingOpen, StateBettingClosed, StateRacing, StateSettled, StateArchived}
	for _, ws := range want {
		if err := r.Advance(); err != nil {
			t.Fatalf("advance to %s: %v", ws, err)
		}
		if r.State != ws {
			t.Fatalf("state %s, want %s", r.State, ws)
		}
		switch ws {
		case StateBettingClosed:
			if r.Outcome == nil {
				t.Fatal("outcome must be computed on BETTING_CLOSED (ROUND-6)")
			}
		case StateRacing:
			if _, err := r.Reveal(); err == nil {
				t.Fatal("seed must still be sealed during RACING")
			}
		case StateSettled:
			if _, err := r.Reveal(); err != nil {
				t.Fatalf("seed must be revealable at SETTLED: %v", err)
			}
		}
	}

	// Advancing past ARCHIVED is an error (immutable terminal).
	if err := r.Advance(); err == nil {
		t.Fatal("advancing past ARCHIVED must error")
	}

	// Audit chain must verify and the events must arrive in order.
	if err := r.Chain().Verify(); err != nil {
		t.Fatalf("audit chain: %v", err)
	}
	for _, ws := range want {
		e := <-events
		ch := e.Payload.(StateChange)
		if ch.To != ws {
			t.Fatalf("event order: got %s want %s", ch.To, ws)
		}
		if ws == StateSettled && ch.Seed == "" {
			t.Fatal("SETTLED event must carry revealed seed")
		}
		if ws == StateBettingOpen && ch.Commit == "" {
			t.Fatal("BETTING_OPEN event must carry commit")
		}
	}
}

func TestRoundVoid(t *testing.T) {
	r, err := NewRound("r2", testDescriptor(), nil)
	if err != nil {
		t.Fatalf("NewRound: %v", err)
	}
	r.Advance() // -> BETTING_OPEN
	if err := r.Void("operator abort"); err != nil {
		t.Fatalf("Void: %v", err)
	}
	if r.State != StateVoid {
		t.Fatalf("state %s, want VOID", r.State)
	}
	// Seed must never reveal on a voided (non-settled) round.
	if _, err := r.Reveal(); err == nil {
		t.Fatal("voided round must not reveal seed")
	}
	if err := r.Chain().Verify(); err != nil {
		t.Fatalf("audit chain: %v", err)
	}
}
