package live

import (
	"context"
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

// betStatus finds a bettor's bet by client key.
func betStatus(t *testing.T, s store.Store, key string) store.Bet {
	t.Helper()
	bets, err := s.BetsForBettor(context.Background(), "alice")
	if err != nil {
		t.Fatalf("bets: %v", err)
	}
	for _, b := range bets {
		if b.ClientKey == key {
			return b
		}
	}
	t.Fatalf("bet %q not found", key)
	return store.Bet{}
}

// TestOrchestratorInRunningSettlesMidRace drives a round to RACING, fires the
// in-running ticker once past the halfway checkpoint, and asserts that the
// CHECKPOINT_LEADER bet settles mid-race while the pre-race WINNER bet stays
// ACCEPTED until the finish. The scheduler and the in-running ticker run on two
// independent gate clocks so the test steps each deterministically.
func TestOrchestratorInRunningSettlesMidRace(t *testing.T) {
	s := store.NewMemory()
	ctx := context.Background()
	if _, err := s.Credit(ctx, "alice", 100, "topup"); err != nil {
		t.Fatalf("credit: %v", err)
	}

	cat := markets.DefaultCatalog()
	b := bus.New(64)
	gc := newGateClock()  // drives the scheduler phases
	irc := newGateClock() // drives the in-running ticker
	settler := settle.New(s, cat)

	cfg := Config{
		Durations: round.Durations{
			Betting:        time.Second,
			BettingClosed:  time.Second,
			Racing:         time.Second,
			SettleCooldown: time.Second,
			BetweenRounds:  time.Second,
		},
		Margins:        odds.DefaultMargins(),
		OddsN:          200,
		Descriptor:     DefaultDescriptor,
		InRunningTick:  time.Second, // one tick spans the whole race → past halfway
		InRunningClock: irc,
	}
	o := New(cat, gc, settler, b, cfg)
	gw := bet.New(s, o, bet.DefaultConfig())

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	done := make(chan struct{})
	go func() { _ = o.Run(runCtx); close(done) }()

	// Betting open: place a WINNER bet (settles at finish) and a CHECKPOINT_LEADER
	// bet (settles mid-race). Both on marble_1.
	gc.waitGate(1)
	roundID := o.CurrentRoundID()
	place := func(market, key string) {
		sel := domain.Selection{Market: market, Outcome: "marble_1"}
		price, ok := o.Odds(roundID, sel)
		if !ok {
			t.Fatalf("no board price for %s:marble_1", market)
		}
		if _, err := gw.Accept(ctx, bet.Request{
			BettorID:   "alice",
			RoundID:    roundID,
			ClientKey:  key,
			Stake:      10,
			Currency:   "PLN",
			Selections: []bet.SelectionBet{{Selection: sel, DisplayedOdds: price}},
		}); err != nil {
			t.Fatalf("accept %s bet: %v", market, err)
		}
	}
	place("WINNER", "win")
	place(markets.CheckpointLeaderCode, "cp")

	// Betting -> betting_closed: the simulation runs on this transition; the
	// scheduler then holds in BETTING_CLOSED for the SP9 #78 Phase 2 pre-race
	// show window before advancing to RACING.
	gc.fireNext()
	gc.waitGate(2)
	if got := o.Snapshot().State; got != round.StateBettingClosed.String() {
		t.Fatalf("state %q, want BETTING_CLOSED", got)
	}
	// Betting_closed -> racing: the in-running ticker launches on RACING entry.
	gc.fireNext()
	gc.waitGate(3)
	if got := o.Snapshot().State; got != round.StateRacing.String() {
		t.Fatalf("state %q, want RACING", got)
	}

	// Fire one in-running tick: elapsed == full race, so the halfway checkpoint
	// has been crossed and the CHECKPOINT_LEADER bet settles now.
	irc.waitGate(1)
	irc.fireNext()

	// Poll until the checkpoint bet is terminal (the ticker settles on its own
	// goroutine). The WINNER bet must still be ACCEPTED.
	deadline := time.Now().Add(2 * time.Second)
	for betStatus(t, s, "cp").Status == store.BetAccepted {
		if time.Now().After(deadline) {
			t.Fatal("checkpoint bet was not settled mid-race")
		}
		time.Sleep(2 * time.Millisecond)
	}
	if got := betStatus(t, s, "win"); got.Status != store.BetAccepted {
		t.Fatalf("winner bet status %s, want still ACCEPTED mid-race", got.Status)
	}
	cpMidRace := betStatus(t, s, "cp")
	wMid, _ := s.Wallet(ctx, "alice")

	// Racing -> settled: the WINNER bet settles now; the checkpoint bet must not
	// be re-settled (no double pay).
	gc.fireNext()
	gc.waitGate(4)
	if got := betStatus(t, s, "win"); got.Status == store.BetAccepted {
		t.Fatalf("winner bet should be terminal after finish, got %s", got.Status)
	}
	if got := betStatus(t, s, "cp"); got.Status != cpMidRace.Status || got.Payout != cpMidRace.Payout {
		t.Fatalf("checkpoint bet changed at finish: %s/%d -> %s/%d (double settle)",
			cpMidRace.Status, cpMidRace.Payout, got.Status, got.Payout)
	}
	// Reserved stake from the checkpoint bet must already have been released mid-race.
	if wMid.Reserved != 10 { // only the winner bet's stake remains reserved mid-race
		t.Fatalf("mid-race reserved %d, want 10 (winner bet only)", wMid.Reserved)
	}

	// Teardown: drain to archived and stop.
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
