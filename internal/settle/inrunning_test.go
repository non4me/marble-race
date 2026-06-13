package settle

import (
	"context"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/markets"
	"github.com/vt/marble-race-betting/internal/store"
)

// statusOf finds a bet by id among the bettor's bets.
func statusOf(t *testing.T, s store.Store, betID string) store.Bet {
	t.Helper()
	bets, err := s.BetsForBettor(context.Background(), "alice")
	if err != nil {
		t.Fatalf("bets: %v", err)
	}
	for _, b := range bets {
		if b.ID == betID {
			return b
		}
	}
	t.Fatalf("bet %s not found", betID)
	return store.Bet{}
}

// Scenario: SettleInRunning settles only the checkpoint bet mid-race and leaves
// the pre-race winner bet ACCEPTED for the finish.
func TestSettleInRunning_SettlesOnlyInRunningLegs(t *testing.T) {
	out := goldenRace(t)
	cpLeader := out.Checkpoints[markets.HalfwayCheckpointIndex][0]
	finishWinner := out.Finish[0]

	s := store.NewMemory()
	eng := New(s, markets.DefaultCatalog())
	ctx := context.Background()

	// In-running bet on the marble that leads the halfway checkpoint.
	cpBet := placeBet(t, s, "cp", 10, 300,
		domain.Selection{Market: "CHECKPOINT_LEADER", Outcome: marble(cpLeader)})
	// Pre-race winner bet on the eventual winner — must be left for the finish.
	placeBet(t, s, "win", 10, 650,
		domain.Selection{Market: "WINNER", Outcome: marble(finishWinner)})

	sum, err := eng.SettleInRunning(ctx, "r1", &out)
	if err != nil {
		t.Fatalf("settle in-running: %v", err)
	}
	if sum.Won != 1 || sum.Lost != 0 || sum.Void != 0 {
		t.Fatalf("summary %+v, want exactly 1 won", sum)
	}

	if got := statusOf(t, s, "cp"); got.Status != store.BetWon {
		t.Fatalf("checkpoint bet status %s, want WON", got.Status)
	}
	if got := statusOf(t, s, "win"); got.Status != store.BetAccepted {
		t.Fatalf("winner bet status %s, want still ACCEPTED (settles at finish)", got.Status)
	}

	// Wallet: 100 staked total minus 20 reserved... started 0, credited 10+10,
	// reserved both, cp won → +payout(10@3.00)=30 credited back.
	w, _ := s.Wallet(ctx, "alice")
	if w.Reserved != 10 { // the winner bet's stake is still reserved
		t.Fatalf("reserved %d, want 10 (winner bet still live)", w.Reserved)
	}
	wantAvail := cpBet.AcceptedOdds.Payout(10) // checkpoint payout credited
	if w.Available != wantAvail {
		t.Fatalf("available %d, want %d", w.Available, wantAvail)
	}
}

// The finish settlement after a mid-race in-running settlement must not double
// pay the checkpoint bet (it is no longer ACCEPTED).
func TestSettleInRunning_ThenFinish_NoDoubleSettle(t *testing.T) {
	out := goldenRace(t)
	cpLeader := out.Checkpoints[markets.HalfwayCheckpointIndex][0]

	s := store.NewMemory()
	eng := New(s, markets.DefaultCatalog())
	ctx := context.Background()

	placeBet(t, s, "cp", 10, 300,
		domain.Selection{Market: "CHECKPOINT_LEADER", Outcome: marble(cpLeader)})

	if _, err := eng.SettleInRunning(ctx, "r1", &out); err != nil {
		t.Fatalf("in-running: %v", err)
	}
	availAfterInRunning, _ := s.Wallet(ctx, "alice")

	// Finish settlement of the whole round must be a no-op for this bet.
	sum, err := eng.SettleRound(ctx, "r1", &out)
	if err != nil {
		t.Fatalf("finish: %v", err)
	}
	if sum.Won != 0 || sum.Lost != 0 || sum.Void != 0 {
		t.Fatalf("finish summary %+v, want all zero (cp bet already terminal)", sum)
	}
	availAfter, _ := s.Wallet(ctx, "alice")
	if availAfter.Available != availAfterInRunning.Available {
		t.Fatalf("double-pay: available moved %d → %d", availAfterInRunning.Available, availAfter.Available)
	}
}
