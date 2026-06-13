package round

import (
	"errors"
	"testing"
)

func TestTransitions(t *testing.T) {
	legal := []struct{ from, to State }{
		{StateScheduled, StateBettingOpen},
		{StateBettingOpen, StateBettingClosed},
		{StateBettingClosed, StateRacing},
		{StateRacing, StateSettled},
		{StateSettled, StateArchived},
		// VOID is reachable from any pre-settlement active state (ROUND VOID path).
		{StateScheduled, StateVoid},
		{StateBettingOpen, StateVoid},
		{StateBettingClosed, StateVoid},
		{StateRacing, StateVoid},
		{StateVoid, StateArchived},
	}
	for _, tc := range legal {
		if err := tc.from.CanTransition(tc.to); err != nil {
			t.Errorf("expected %s->%s legal, got %v", tc.from, tc.to, err)
		}
	}

	illegal := []struct{ from, to State }{
		{StateScheduled, StateRacing},      // can't skip betting
		{StateBettingOpen, StateRacing},    // must close first
		{StateSettled, StateRacing},        // no going back
		{StateArchived, StateBettingOpen},  // archived is immutable
		{StateArchived, StateVoid},         // archived is immutable
		{StateSettled, StateVoid},          // already settled, can't void
		{StateBettingClosed, StateSettled}, // must race first
	}
	for _, tc := range illegal {
		if err := tc.from.CanTransition(tc.to); !errors.Is(err, ErrIllegalTransition) {
			t.Errorf("expected %s->%s illegal, got %v", tc.from, tc.to, err)
		}
	}
}

func TestTerminalStates(t *testing.T) {
	if !StateArchived.IsTerminal() {
		t.Error("ARCHIVED must be terminal")
	}
	for _, s := range []State{StateScheduled, StateBettingOpen, StateBettingClosed, StateRacing, StateSettled, StateVoid} {
		if s.IsTerminal() {
			t.Errorf("%s must not be terminal", s)
		}
	}
}

func TestStateStringRoundTrip(t *testing.T) {
	for _, s := range AllStates() {
		got, err := ParseState(s.String())
		if err != nil {
			t.Fatalf("ParseState(%q): %v", s, err)
		}
		if got != s {
			t.Fatalf("round-trip %q -> %v", s, got)
		}
	}
	if _, err := ParseState("NONSENSE"); err == nil {
		t.Error("ParseState should reject unknown state")
	}
}
