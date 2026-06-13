package live

import (
	"context"
	"testing"
	"time"

	"github.com/vt/marble-race-betting/internal/bus"
	"github.com/vt/marble-race-betting/internal/markets"
	"github.com/vt/marble-race-betting/internal/odds"
	"github.com/vt/marble-race-betting/internal/round"
	"github.com/vt/marble-race-betting/internal/settle"
	"github.com/vt/marble-race-betting/internal/store"
)

// SP9 #115b (task #121) — the next-round priors are precomputed in a
// goroutine triggered from RACING-entry of the current round, so the
// post-last-finish gap is bounded by env-only durations (SETTLE+BETWEEN)
// instead of also paying the ~8 s ConditionedPriors burn that used to land
// in runOneRound BEFORE the new round's BETTING_OPEN could fire.

// TestPrebakeFiresOnRacingAndIsConsumedByNextRound walks two full rounds
// and asserts the prebake lifecycle: round 1 (cold start) takes the inline
// bake path, round 1's RACING entry kicks off the prebake goroutine, round
// 2 consumes the prebaked board instead of computing inline, and round 2's
// RACING entry then kicks off the prebake for round 3.
func TestPrebakeFiresOnRacingAndIsConsumedByNextRound(t *testing.T) {
	s := store.NewMemory()
	ctx := context.Background()

	cat := markets.DefaultCatalog()
	b := bus.New(64)
	gc := newGateClock()
	settler := settle.New(s, cat)

	cfg := Config{
		Durations: round.Durations{
			Betting:        time.Second,
			BettingClosed:  time.Second,
			Racing:         time.Second,
			SettleCooldown: time.Second,
			BetweenRounds:  time.Second,
		},
		Margins:    odds.DefaultMargins(),
		OddsN:      200, // matches existing tests; ConditionedPriors here is ms, not seconds
		Descriptor: DefaultDescriptor,
	}
	o := New(cat, gc, settler, b, cfg)

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	done := make(chan struct{})
	go func() { _ = o.Run(runCtx); close(done) }()

	// Round 1: cold-start, inline bake. Prebake must NOT be in flight
	// before RACING entry (nothing has triggered it yet).
	gc.waitGate(1) // BETTING_OPEN
	if inFlight := o.testPrebakeInFlight(); inFlight {
		t.Fatalf("round 1 BETTING_OPEN: prebake should not be in flight yet, got inFlight=true")
	}
	round1ID := o.CurrentRoundID()

	gc.fireNext()
	gc.waitGate(2) // BETTING_CLOSED — still no prebake (it triggers on RACING)
	if inFlight := o.testPrebakeInFlight(); inFlight {
		t.Fatalf("round 1 BETTING_CLOSED: prebake should not be in flight yet, got inFlight=true")
	}

	gc.fireNext()
	gc.waitGate(3) // RACING — prebake for round 2 should kick off here.

	// Wait up to 5 s for the prebake to deposit a result. OddsN=200 priors
	// is well under a second; the timeout is just to keep a future
	// regression from hanging CI.
	if !o.testWaitPrebakeReady(5 * time.Second) {
		t.Fatalf("prebake never deposited a result after RACING entry")
	}

	gc.fireNext()
	gc.waitGate(4) // SETTLED — round 1 finishing.

	// Round 1 fully settled and archived. Now round 2 should consume the
	// already-deposited prebake instead of running ConditionedPriors inline.
	// We can't observe the consume happen mid-flight (it's instant), but we
	// can verify the channel is drained AND the in-flight flag is now true
	// AGAIN by the time round 2 reaches RACING (round 2's RACING entry
	// triggers prebake for round 3).
	gc.fireNext()  // archive round 1 → advances run() loop into BetweenRounds
	gc.waitGate(5) // BetweenRounds clock.After
	gc.fireNext()  // expire BetweenRounds → next runOneRound starts
	gc.waitGate(6) // round 2 BETTING_OPEN

	round2ID := o.CurrentRoundID()
	if round2ID == round1ID {
		t.Fatalf("round 1 and round 2 share id %q (SP9 #97.1 expects per-seed commit ids)", round1ID)
	}
	// At round 2 BETTING_OPEN, the prebake we deposited has been CONSUMED.
	// inFlight should be false and prebakeReady should be empty.
	if o.testPrebakeInFlight() {
		t.Errorf("round 2 BETTING_OPEN: prebake should have been consumed, inFlight=true")
	}
	if o.testPrebakeReadyLen() != 0 {
		t.Errorf("round 2 BETTING_OPEN: prebakeReady should be empty (consumed), len=%d", o.testPrebakeReadyLen())
	}

	// Drive round 2 to RACING; that should re-kick the prebake for round 3.
	gc.fireNext()
	gc.waitGate(7) // BETTING_CLOSED
	gc.fireNext()
	gc.waitGate(8) // RACING

	if !o.testPrebakeInFlight() && o.testPrebakeReadyLen() == 0 {
		t.Errorf("round 2 RACING: expected prebake for round 3 to be in flight or ready, neither")
	}

	// Tear down.
	gc.fireNext()
	cancel()
	for {
		select {
		case <-done:
			return
		default:
			gc.fireNext()
		}
	}
}

// TestPrebakeCancelOnShutdown verifies the prebake goroutine doesn't pin
// the run context after the orchestrator is cancelled: the in-flight flag
// must be cleared so a restart's first round picks the inline path cleanly
// rather than blocking forever on a never-deposited channel.
func TestPrebakeCancelOnShutdown(t *testing.T) {
	s := store.NewMemory()
	ctx := context.Background()

	cat := markets.DefaultCatalog()
	b := bus.New(64)
	gc := newGateClock()
	settler := settle.New(s, cat)

	cfg := Config{
		Durations: round.Durations{
			Betting:        time.Second,
			BettingClosed:  time.Second,
			Racing:         time.Second,
			SettleCooldown: time.Second,
			BetweenRounds:  time.Second,
		},
		Margins:    odds.DefaultMargins(),
		OddsN:      200,
		Descriptor: DefaultDescriptor,
	}
	o := New(cat, gc, settler, b, cfg)

	runCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { _ = o.Run(runCtx); close(done) }()

	gc.waitGate(1)
	gc.fireNext()
	gc.waitGate(2)
	gc.fireNext()
	gc.waitGate(3) // RACING — prebake fires.

	cancel()
	// Drain any pending clock gates so RunRound + run() can observe ctx.Done.
	go func() {
		for {
			select {
			case <-done:
				return
			default:
				gc.fireNext()
			}
		}
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatalf("orchestrator did not stop within 5 s after cancel")
	}

	// The prebake goroutine outlives Run() — it does CPU-bound MC sampling
	// that can't be preempted. After it completes it will EITHER have
	// deposited to prebakeReady (success path: inFlight=true + channel
	// non-empty) OR cleared the in-flight flag (error/dropped paths).
	// Wait for stabilization so we're not asserting on a transient
	// mid-bake state.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if o.testPrebakeReadyLen() > 0 || !o.testPrebakeInFlight() {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	inFlight := o.testPrebakeInFlight()
	ready := o.testPrebakeReadyLen() > 0
	if inFlight && !ready {
		t.Fatalf("after shutdown stabilization: prebakeInFlight=true but no value ready — would deadlock a consumer")
	}
}

// --- test helpers reaching into package-private prebake state ---

func (o *Orchestrator) testPrebakeInFlight() bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.prebakeInFlight
}

func (o *Orchestrator) testPrebakeReadyLen() int { return len(o.prebakeReady) }

// testWaitPrebakeReady polls prebakeReady until it has a buffered value or
// the timeout elapses. Returns true on success.
func (o *Orchestrator) testWaitPrebakeReady(timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if len(o.prebakeReady) > 0 {
			return true
		}
		time.Sleep(5 * time.Millisecond)
	}
	return len(o.prebakeReady) > 0
}
