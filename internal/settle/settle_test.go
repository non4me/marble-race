package settle

import (
	"context"
	"fmt"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/markets"
	"github.com/vt/marble-race-betting/internal/sim"
	"github.com/vt/marble-race-betting/internal/store"
)

// goldenRace simulates a fixed descriptor + seed and returns its deterministic
// outcome, so scenarios can bet on (and against) the real winner without
// hard-coding it.
func goldenRace(t *testing.T) sim.Outcome {
	t.Helper()
	desc := sim.RaceDescriptor{
		TrackID:      "oval",
		TrackVersion: "v1",
		MarbleCount:  8,
		Forms:        []int{2, -1, 0, 1, -2, 0, 2, -1},
	}
	seed, err := domain.SeedFromHex("0123456789abcdeffedcba98765432100123456789abcdeffedcba9876543210")
	if err != nil {
		t.Fatalf("seed: %v", err)
	}
	out, err := sim.Simulate(desc, seed)
	if err != nil {
		t.Fatalf("simulate: %v", err)
	}
	return out
}

func marble(id domain.MarbleID) string { return fmt.Sprintf("marble_%d", id) }

// placeBet credits the bettor and reserves a bet directly through the store
// (the gateway has its own tests); returns the persisted bet.
func placeBet(t *testing.T, s store.Store, id string, stake domain.Money, odds domain.OddsValue, sels ...domain.Selection) store.Bet {
	t.Helper()
	ctx := context.Background()
	if _, err := s.Credit(ctx, "alice", stake, "topup"); err != nil {
		t.Fatalf("credit: %v", err)
	}
	b, _, err := s.AcceptBet(ctx, store.Bet{
		ID:           id,
		BettorID:     "alice",
		RoundID:      "r1",
		ClientKey:    id,
		Selections:   sels,
		Stake:        stake,
		AcceptedOdds: odds,
	})
	if err != nil {
		t.Fatalf("accept %s: %v", id, err)
	}
	return b
}

// Scenario: a single Winner bet on the marble that actually wins.
//
//	Given a settled round whose winner is marble W
//	And alice staked 10 at odds 6.50 on WINNER:marble_W
//	When the round is settled
//	Then the bet is WON and her payout (65) is credited.
func TestSettle_WinnerBet_OnWinner_Wins(t *testing.T) {
	out := goldenRace(t)
	winner := out.Finish[0]

	s := store.NewMemory()
	placeBet(t, s, "b1", 10, 650, domain.Selection{Market: "WINNER", Outcome: marble(winner)})

	eng := New(s, markets.DefaultCatalog())
	sum, err := eng.SettleRound(context.Background(), "r1", &out)
	if err != nil {
		t.Fatalf("settle: %v", err)
	}
	if sum.Won != 1 || sum.Lost != 0 || sum.Void != 0 {
		t.Fatalf("summary %+v, want 1 won", sum)
	}
	w, _ := s.Wallet(context.Background(), "alice")
	// staked 10 (avail 0, reserved 10) -> win releases stake, credits 10*6.50=65.
	if w.Available != 65 || w.Reserved != 0 {
		t.Fatalf("wallet %+v, want {65,0}", w)
	}
}

// Scenario: a Winner bet on a marble that does not win loses the stake.
func TestSettle_WinnerBet_OnLoser_Loses(t *testing.T) {
	out := goldenRace(t)
	winner := out.Finish[0]
	loser := winner%8 + 1 // some other marble in 1..8

	s := store.NewMemory()
	placeBet(t, s, "b1", 10, 650, domain.Selection{Market: "WINNER", Outcome: marble(loser)})

	eng := New(s, markets.DefaultCatalog())
	sum, err := eng.SettleRound(context.Background(), "r1", &out)
	if err != nil {
		t.Fatalf("settle: %v", err)
	}
	if sum.Lost != 1 {
		t.Fatalf("summary %+v, want 1 lost", sum)
	}
	w, _ := s.Wallet(context.Background(), "alice")
	if w.Available != 0 || w.Reserved != 0 {
		t.Fatalf("wallet %+v, want {0,0}", w)
	}
}

// Scenario: a 2-leg combo loses if any leg loses, even when the other wins.
func TestSettle_Combo_OneLegLoses_Loses(t *testing.T) {
	out := goldenRace(t)
	winner := out.Finish[0]
	loser := winner%8 + 1

	s := store.NewMemory()
	// Leg 1 wins (real winner), leg 2 loses (wrong winner). Combo must lose.
	placeBet(t, s, "b1", 10, 1170,
		domain.Selection{Market: "WINNER", Outcome: marble(winner)},
		domain.Selection{Market: "WINNER", Outcome: marble(loser)},
	)

	eng := New(s, markets.DefaultCatalog())
	if _, err := eng.SettleRound(context.Background(), "r1", &out); err != nil {
		t.Fatalf("settle: %v", err)
	}
	w, _ := s.Wallet(context.Background(), "alice")
	if w.Available != 0 {
		t.Fatalf("losing combo paid out: %+v", w)
	}
}

// Scenario: a combo where every leg wins pays out at the product odds.
func TestSettle_Combo_AllLegsWin_Wins(t *testing.T) {
	out := goldenRace(t)
	winner := out.Finish[0]

	s := store.NewMemory()
	// WINNER:winner AND TOP_3:winner — both true. Product odds 11.70.
	placeBet(t, s, "b1", 10, 1170,
		domain.Selection{Market: "WINNER", Outcome: marble(winner)},
		domain.Selection{Market: "TOP_3", Outcome: marble(winner)},
	)

	eng := New(s, markets.DefaultCatalog())
	sum, err := eng.SettleRound(context.Background(), "r1", &out)
	if err != nil {
		t.Fatalf("settle: %v", err)
	}
	if sum.Won != 1 {
		t.Fatalf("summary %+v, want 1 won", sum)
	}
	w, _ := s.Wallet(context.Background(), "alice")
	if w.Available != 117 { // 10 * 11.70
		t.Fatalf("wallet %+v, want avail 117", w)
	}
}

// Scenario: a voided round refunds every stake regardless of selection.
func TestSettle_VoidRound_RefundsAll(t *testing.T) {
	out := goldenRace(t)
	loser := out.Finish[0]%8 + 1

	s := store.NewMemory()
	placeBet(t, s, "b1", 10, 650, domain.Selection{Market: "WINNER", Outcome: marble(loser)})

	eng := New(s, markets.DefaultCatalog())
	sum, err := eng.SettleRound(context.Background(), "r1", nil) // nil outcome = void
	if err != nil {
		t.Fatalf("settle: %v", err)
	}
	if sum.Void != 1 {
		t.Fatalf("summary %+v, want 1 void", sum)
	}
	w, _ := s.Wallet(context.Background(), "alice")
	if w.Available != 10 || w.Reserved != 0 {
		t.Fatalf("void did not refund: %+v", w)
	}
}

// Scenario: re-settling an already-settled round is a no-op (no double credit).
func TestSettle_Idempotent(t *testing.T) {
	out := goldenRace(t)
	winner := out.Finish[0]

	s := store.NewMemory()
	placeBet(t, s, "b1", 10, 650, domain.Selection{Market: "WINNER", Outcome: marble(winner)})

	eng := New(s, markets.DefaultCatalog())
	ctx := context.Background()
	if _, err := eng.SettleRound(ctx, "r1", &out); err != nil {
		t.Fatalf("first settle: %v", err)
	}
	first, _ := s.Wallet(ctx, "alice")

	// Second pass finds no still-accepted bets, so nothing is recounted or paid.
	sum, err := eng.SettleRound(ctx, "r1", &out)
	if err != nil {
		t.Fatalf("re-settle: %v", err)
	}
	if sum.Won != 0 || sum.Lost != 0 || sum.Void != 0 {
		t.Fatalf("re-settle recounted bets: %+v", sum)
	}
	if again, _ := s.Wallet(ctx, "alice"); again != first {
		t.Fatalf("re-settle changed wallet: %+v -> %+v", first, again)
	}
}
