package round

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/vt/marble-race-betting/internal/bus"
)

// immediateClock fires every After channel right away, so a full round cycle
// runs to completion without real waiting while still exercising the per-phase
// hold logic. It counts how many holds were requested.
type immediateClock struct{ holds atomic.Int64 }

func (c *immediateClock) Now() time.Time { return time.Unix(0, 0) }

func (c *immediateClock) After(d time.Duration) <-chan time.Time {
	c.holds.Add(1)
	ch := make(chan time.Time, 1)
	ch <- time.Unix(0, 0)
	return ch
}

func TestSchedulerRunsFullCycle(t *testing.T) {
	b := bus.New(64)
	events := b.Subscribe(EvRoundStateChanged)
	clk := &immediateClock{}
	s := NewScheduler(clk, DefaultDurations())

	r, err := NewRound("sched-1", testDescriptor(), b)
	if err != nil {
		t.Fatalf("NewRound: %v", err)
	}
	if err := s.RunRound(context.Background(), r); err != nil {
		t.Fatalf("RunRound: %v", err)
	}
	if r.State != StateArchived {
		t.Fatalf("final state %s, want ARCHIVED", r.State)
	}
	// SP9 #78 Phase 2: four phases hold (BETTING_OPEN, BETTING_CLOSED,
	// RACING, SETTLED). BETTING_CLOSED's hold is the pre-race show window
	// for the client's release+lineup animation; if a future change zeros
	// it out, the release sequence would have no time to play before RACING.
	if got := clk.holds.Load(); got != 4 {
		t.Fatalf("holds=%d, want 4", got)
	}

	got := drainStates(events)
	want := []State{StateBettingOpen, StateBettingClosed, StateRacing, StateSettled, StateArchived}
	if len(got) != len(want) {
		t.Fatalf("got %d events %v, want %d %v", len(got), got, len(want), want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("event %d: got %s want %s", i, got[i], want[i])
		}
	}
	if err := r.Chain().Verify(); err != nil {
		t.Fatalf("audit chain: %v", err)
	}
}

func TestSchedulerVoidsOnBadDescriptor(t *testing.T) {
	clk := &immediateClock{}
	s := NewScheduler(clk, DefaultDurations())
	desc := testDescriptor()
	desc.TrackID = "does-not-exist" // simulation will fail at BETTING_CLOSED

	r, err := NewRound("sched-bad", desc, nil)
	if err != nil {
		t.Fatalf("NewRound: %v", err)
	}
	if err := s.RunRound(context.Background(), r); err != nil {
		t.Fatalf("RunRound should void, not error: %v", err)
	}
	if r.State != StateArchived {
		t.Fatalf("voided round must end ARCHIVED, got %s", r.State)
	}
}

func TestSchedulerStopsOnCancel(t *testing.T) {
	clk := &immediateClock{}
	s := NewScheduler(clk, DefaultDurations())
	ctx, cancel := context.WithCancel(context.Background())
	cancel() // cancel before running

	r, _ := NewRound("sched-cancel", testDescriptor(), nil)
	if err := s.RunRound(ctx, r); err != nil {
		t.Fatalf("RunRound: %v", err)
	}
	// First phase hold sees the cancelled context and returns immediately.
	if r.State != StateScheduled {
		t.Fatalf("cancelled before first advance, state=%s want SCHEDULED", r.State)
	}
}

// TestPhaseHoldBettingClosed pins down the SP9 #78 Phase 2 contract: the
// scheduler must hold in BETTING_CLOSED for the configured duration so the
// client's release+lineup intro has a window before RACING playback begins.
// Pre-Phase-2 this returned 0 (instant transition), which is what regressing
// the lineup choreography would look like at the source.
func TestPhaseHoldBettingClosed(t *testing.T) {
	d := Durations{BettingClosed: 5 * time.Second}
	if got, want := d.phaseHold(StateBettingClosed), 5*time.Second; got != want {
		t.Fatalf("phaseHold(BETTING_CLOSED)=%s, want %s", got, want)
	}
	// And DefaultDurations() must produce a positive value out of the box,
	// otherwise prod deploys without the env var set would skip the show.
	if got := DefaultDurations().BettingClosed; got <= 0 {
		t.Fatalf("DefaultDurations().BettingClosed=%s, want positive", got)
	}
}

// recordingClock fires every After right away (so a round runs end-to-end in
// the test) and captures the requested duration of each hold, so a test can
// pin which states asked for what dwell. Used by SP9 #115 to verify the new
// per-round RACING override.
type recordingClock struct{ durs []time.Duration }

func (c *recordingClock) Now() time.Time { return time.Unix(0, 0) }
func (c *recordingClock) After(d time.Duration) <-chan time.Time {
	c.durs = append(c.durs, d)
	ch := make(chan time.Time, 1)
	ch <- time.Unix(0, 0)
	return ch
}

// SP9 #115: RacingDwellOverride wins over Durations.Racing on a per-round
// basis, so the orchestrator can derive the dwell from outcome.Timeline and
// end RACING right when the last marble crosses the finish.
func TestSchedulerRacingDwellOverride(t *testing.T) {
	// Three phases come before RACING (BETTING_OPEN, BETTING_CLOSED) and one
	// (SETTLED) comes after. With distinct values we can identify which
	// duration the scheduler used for RACING.
	d := Durations{
		Betting:        7 * time.Second,
		BettingClosed:  11 * time.Second,
		Racing:         42 * time.Second, // fallback — should NOT be seen
		SettleCooldown: 13 * time.Second,
		BetweenRounds:  3 * time.Second,
	}
	clk := &recordingClock{}
	s := NewScheduler(clk, d)
	// Override returns a constant 19 s regardless of the round; this is the
	// value the scheduler must dwell in RACING.
	s.RacingDwellOverride = func(r *Round) time.Duration { return 19 * time.Second }

	r, err := NewRound("sched-dwell-override", testDescriptor(), nil)
	if err != nil {
		t.Fatalf("NewRound: %v", err)
	}
	if err := s.RunRound(context.Background(), r); err != nil {
		t.Fatalf("RunRound: %v", err)
	}
	// Phase order (matching TestSchedulerRunsFullCycle): BETTING_OPEN,
	// BETTING_CLOSED, RACING, SETTLED — four holds. The RACING hold (index 2)
	// must be the override, not Durations.Racing.
	want := []time.Duration{7 * time.Second, 11 * time.Second, 19 * time.Second, 13 * time.Second}
	if len(clk.durs) != len(want) {
		t.Fatalf("hold count=%d (%v), want %d (%v)", len(clk.durs), clk.durs, len(want), want)
	}
	for i, w := range want {
		if clk.durs[i] != w {
			t.Fatalf("hold[%d]=%s, want %s (all=%v)", i, clk.durs[i], w, clk.durs)
		}
	}
}

// SP9 #115: when the override returns 0 (e.g. no outcome yet, empty timeline)
// the scheduler must fall back to Durations.Racing — otherwise a defensive
// short-circuit in the override would zero out the RACING window entirely.
func TestSchedulerRacingDwellOverrideFallback(t *testing.T) {
	d := Durations{
		Betting:        1 * time.Second,
		BettingClosed:  1 * time.Second,
		Racing:         55 * time.Second, // must be used as fallback
		SettleCooldown: 1 * time.Second,
		BetweenRounds:  0,
	}
	clk := &recordingClock{}
	s := NewScheduler(clk, d)
	s.RacingDwellOverride = func(r *Round) time.Duration { return 0 }

	r, _ := NewRound("sched-dwell-fallback", testDescriptor(), nil)
	if err := s.RunRound(context.Background(), r); err != nil {
		t.Fatalf("RunRound: %v", err)
	}
	if got, want := clk.durs[2], 55*time.Second; got != want {
		t.Fatalf("RACING hold=%s, want fallback %s (all=%v)", got, want, clk.durs)
	}
}

func drainStates(ch <-chan bus.Event) []State {
	var out []State
	for {
		select {
		case e := <-ch:
			out = append(out, e.Payload.(StateChange).To)
		default:
			return out
		}
	}
}
