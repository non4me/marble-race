package live

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/vt/marble-race-betting/internal/bet"
	"github.com/vt/marble-race-betting/internal/bus"
	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/markets"
	"github.com/vt/marble-race-betting/internal/odds"
	"github.com/vt/marble-race-betting/internal/round"
	"github.com/vt/marble-race-betting/internal/settle"
	"github.com/vt/marble-race-betting/internal/store"
)

// gateClock hands out a fresh channel for each After call and lets the test
// fire them one at a time, stepping the scheduler phase by phase.
type gateClock struct {
	mu    sync.Mutex
	cond  *sync.Cond
	gates []chan time.Time
	fired int
}

func newGateClock() *gateClock {
	c := &gateClock{}
	c.cond = sync.NewCond(&c.mu)
	return c
}

func (c *gateClock) Now() time.Time { return time.Now() }

func (c *gateClock) After(time.Duration) <-chan time.Time {
	ch := make(chan time.Time, 1)
	c.mu.Lock()
	c.gates = append(c.gates, ch)
	c.cond.Broadcast()
	c.mu.Unlock()
	return ch
}

// waitGate blocks until at least n After calls have been made in total.
func (c *gateClock) waitGate(n int) {
	c.mu.Lock()
	for len(c.gates) < n {
		c.cond.Wait()
	}
	c.mu.Unlock()
}

// fireNext releases the oldest not-yet-fired gate, unblocking that phase.
func (c *gateClock) fireNext() {
	c.mu.Lock()
	for len(c.gates) <= c.fired {
		c.cond.Wait()
	}
	ch := c.gates[c.fired]
	c.fired++
	c.mu.Unlock()
	ch <- time.Now()
}

// TestOrchestratorFullCycle drives one complete round and asserts that a bet
// placed during the betting window is settled correctly against the round's
// actual outcome — whichever marble happens to win.
func TestOrchestratorFullCycle(t *testing.T) {
	s := store.NewMemory()
	ctx := context.Background()
	if _, err := s.Credit(ctx, "alice", 100, "topup"); err != nil {
		t.Fatalf("credit: %v", err)
	}

	cat := markets.DefaultCatalog()
	b := bus.New(64)
	gc := newGateClock()
	settler := settle.New(s, cat)

	cfg := Config{
		// Every phase has a positive hold so it gates on the clock.
		Durations: round.Durations{
			Betting:        time.Second,
			BettingClosed:  time.Second,
			Racing:         time.Second,
			SettleCooldown: time.Second,
			BetweenRounds:  time.Second,
		},
		Margins:    odds.DefaultMargins(),
		OddsN:      200, // small but enough for a stable board in tests
		Descriptor: DefaultDescriptor,
	}
	o := New(cat, gc, settler, b, cfg)
	gw := bet.New(s, o, bet.DefaultConfig())

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	done := make(chan struct{})
	go func() { _ = o.Run(runCtx); close(done) }()

	// Phase 1: betting is open. Place a Winner bet on marble_1.
	gc.waitGate(1)
	if got := o.Snapshot().State; got != round.StateBettingOpen.String() {
		t.Fatalf("state %q, want BETTING_OPEN", got)
	}
	roundID := o.CurrentRoundID()
	if !o.Accepts(roundID) {
		t.Fatal("round should accept bets while open")
	}
	sel := domain.Selection{Market: "WINNER", Outcome: "marble_1"}
	price, ok := o.Odds(roundID, sel)
	if !ok {
		t.Fatal("no board price for WINNER:marble_1")
	}
	_, err := gw.Accept(ctx, bet.Request{
		BettorID:   "alice",
		RoundID:    roundID,
		ClientKey:  "k1",
		Stake:      10,
		Currency:   "PLN",
		Selections: []bet.SelectionBet{{Selection: sel, DisplayedOdds: price}},
	})
	if err != nil {
		t.Fatalf("accept bet: %v", err)
	}

	// Advance betting -> betting_closed (the round transitions; the scheduler
	// holds in BETTING_CLOSED for the SP9 #78 Phase 2 pre-race show window
	// before advancing to RACING).
	gc.fireNext()
	gc.waitGate(2)
	if got := o.Snapshot().State; got != round.StateBettingClosed.String() {
		t.Fatalf("state %q, want BETTING_CLOSED", got)
	}
	// Advance betting_closed -> racing (simulation already ran on the
	// BETTING_OPEN→BETTING_CLOSED transition; this hold is the pre-race show).
	gc.fireNext()
	gc.waitGate(3)
	winner := o.Snapshot().Outcome.Finish[0]

	// Advance racing -> settled (settlement runs synchronously in the hook).
	gc.fireNext()
	gc.waitGate(4)

	// Settlement is complete now. Verify the bet and wallet.
	bets, _ := s.BetsForBettor(ctx, "alice")
	if len(bets) != 1 {
		t.Fatalf("want 1 bet, got %d", len(bets))
	}
	got := bets[0]
	w, _ := s.Wallet(ctx, "alice")
	if winner == 1 {
		if got.Status != store.BetWon {
			t.Fatalf("marble_1 won the race but bet status is %s", got.Status)
		}
		wantAvail := domain.Money(90) + price.Payout(10)
		if w.Available != wantAvail || w.Reserved != 0 {
			t.Fatalf("wallet %+v, want avail %d", w, wantAvail)
		}
		if got.Payout != price.Payout(10) {
			t.Fatalf("payout %d, want %d", got.Payout, price.Payout(10))
		}
	} else {
		if got.Status != store.BetLost {
			t.Fatalf("marble_1 lost (winner %d) but bet status is %s", winner, got.Status)
		}
		if w.Available != 90 || w.Reserved != 0 {
			t.Fatalf("wallet %+v, want avail 90", w)
		}
	}

	// Tear down: advance to archived and stop the loop.
	gc.fireNext()
	cancel()
	for {
		select {
		case <-done:
			return
		default:
			gc.fireNext() // release any pending between-rounds / next-round gates
		}
	}
}

// compile-time check that Orchestrator satisfies the gateway's Book.
var _ bet.Book = (*Orchestrator)(nil)

// recordingLog is a RoundLog test double that captures appended records into
// a slice under a mutex. The orchestrator goroutine and the test goroutine
// both touch it so the lock is required for the race detector.
type recordingLog struct {
	mu      sync.Mutex
	entries []RoundRecord
}

func (l *recordingLog) Append(r RoundRecord) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.entries = append(l.entries, r)
}

func (l *recordingLog) snapshot() []RoundRecord {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := make([]RoundRecord, len(l.entries))
	copy(out, l.entries)
	return out
}

// TestOrchestratorWritesRoundLog asserts the SP9 #103 audit-trail wiring: a
// settled round must produce exactly one RoundRecord with the full commit,
// the revealed seed, the descriptor used, and the finish order surfaced in
// the snapshot. If this regresses, any later player complaint goes back to
// being unreproducible after a restart — the very bug #103 closes.
func TestOrchestratorWritesRoundLog(t *testing.T) {
	s := store.NewMemory()
	ctx := context.Background()

	cat := markets.DefaultCatalog()
	b := bus.New(64)
	gc := newGateClock()
	settler := settle.New(s, cat)
	log := &recordingLog{}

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
		RoundLog:   log,
		SimVersion: "test@v0",
	}
	o := New(cat, gc, settler, b, cfg)

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	done := make(chan struct{})
	go func() { _ = o.Run(runCtx); close(done) }()

	gc.waitGate(1) // BETTING_OPEN
	roundID := string(o.CurrentRoundID())
	commit := o.Snapshot().Commit
	gc.fireNext()
	gc.waitGate(2) // BETTING_CLOSED
	gc.fireNext()
	gc.waitGate(3) // RACING
	finish := append([]domain.MarbleID(nil), o.Snapshot().Outcome.Finish...)
	gc.fireNext()
	gc.waitGate(4) // SETTLED

	// Settlement fires the audit append in the scheduler goroutine before
	// onTransition returns; by the time we observe gate 4 the write has
	// completed. No polling needed.
	entries := log.snapshot()
	if len(entries) != 1 {
		t.Fatalf("expected 1 round logged after SETTLED, got %d", len(entries))
	}
	rec := entries[0]
	if rec.RoundID != roundID {
		t.Errorf("RoundID %q, want %q", rec.RoundID, roundID)
	}
	if rec.Commit != commit || len(rec.Commit) != 64 {
		t.Errorf("Commit %q (len %d), want full 64-hex matching snapshot %q",
			rec.Commit, len(rec.Commit), commit)
	}
	if len(rec.Seed) == 0 {
		t.Error("Seed missing — repro is impossible without it")
	}
	if rec.Descriptor.MarbleCount == 0 || rec.Descriptor.TrackID == "" {
		t.Errorf("Descriptor not captured: %+v", rec.Descriptor)
	}
	if rec.SimVersion != "test@v0" {
		t.Errorf("SimVersion %q, want test@v0 (so cross-version repro mismatch is attributable)", rec.SimVersion)
	}
	if len(rec.Finish) != len(finish) {
		t.Fatalf("Finish len %d, want %d", len(rec.Finish), len(finish))
	}
	for i := range finish {
		if rec.Finish[i] != finish[i] {
			t.Errorf("Finish[%d] = %d, want %d", i, rec.Finish[i], finish[i])
		}
	}
	if rec.SettledAt.IsZero() {
		t.Error("SettledAt zero — operator timeline lookup needs this")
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
