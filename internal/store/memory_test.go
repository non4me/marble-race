package store

import (
	"context"
	"errors"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/wallet"
)

func sampleBet(id, key string, stake domain.Money) Bet {
	return Bet{
		ID:           id,
		BettorID:     "alice",
		RoundID:      "r1",
		ClientKey:    key,
		Selections:   []domain.Selection{{Market: "WINNER", Outcome: "marble_3"}},
		Stake:        stake,
		AcceptedOdds: 650,
	}
}

func TestAcceptBetReservesAtomically(t *testing.T) {
	ctx := context.Background()
	s := NewMemory()
	if _, err := s.Credit(ctx, "alice", 100, "topup"); err != nil {
		t.Fatalf("Credit: %v", err)
	}
	b, replay, err := s.AcceptBet(ctx, sampleBet("bet1", "k1", 40))
	if err != nil {
		t.Fatalf("AcceptBet: %v", err)
	}
	if replay {
		t.Fatal("first accept should not be a replay")
	}
	if b.Status != BetAccepted || b.AcceptedAt.IsZero() {
		t.Fatalf("bet not accepted: %+v", b)
	}
	w, _ := s.Wallet(ctx, "alice")
	if w.Available != 60 || w.Reserved != 40 {
		t.Fatalf("wallet %+v, want {60,40}", w)
	}
}

func TestAcceptBetIdempotent(t *testing.T) {
	ctx := context.Background()
	s := NewMemory()
	s.Credit(ctx, "alice", 100, "topup")

	first, _, err := s.AcceptBet(ctx, sampleBet("bet1", "dup", 40))
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	// Retry with same client key but a different bet id / stake: must return the
	// original and not debit again (BET-7).
	again, replay, err := s.AcceptBet(ctx, sampleBet("bet2", "dup", 999))
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	if !replay {
		t.Fatal("retry must be flagged as replay")
	}
	if again.ID != first.ID {
		t.Fatalf("replay returned bet %s, want original %s", again.ID, first.ID)
	}
	w, _ := s.Wallet(ctx, "alice")
	if w.Available != 60 || w.Reserved != 40 {
		t.Fatalf("wallet re-debited: %+v, want {60,40}", w)
	}
}

func TestAcceptBetInsufficient(t *testing.T) {
	ctx := context.Background()
	s := NewMemory()
	s.Credit(ctx, "alice", 30, "topup")
	if _, _, err := s.AcceptBet(ctx, sampleBet("bet1", "k", 40)); !errors.Is(err, wallet.ErrInsufficient) {
		t.Fatalf("want ErrInsufficient, got %v", err)
	}
	w, _ := s.Wallet(ctx, "alice")
	if w.Available != 30 || w.Reserved != 0 {
		t.Fatalf("rejected bet must not change wallet: %+v", w)
	}
}

func TestSettleWinLossVoid(t *testing.T) {
	for _, tc := range []struct {
		name      string
		status    BetStatus
		payout    domain.Money
		wantAvail domain.Money
		wantRes   domain.Money
	}{
		{"win", BetWon, 260, 60 + 260, 0},
		{"loss", BetLost, 0, 60, 0},
		{"void", BetVoid, 0, 100, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			s := NewMemory()
			s.Credit(ctx, "alice", 100, "topup")
			s.AcceptBet(ctx, sampleBet("bet1", "k", 40))

			b, err := s.SettleBet(ctx, "bet1", tc.status, tc.payout)
			if err != nil {
				t.Fatalf("SettleBet: %v", err)
			}
			if b.Status != tc.status {
				t.Fatalf("status %s, want %s", b.Status, tc.status)
			}
			w, _ := s.Wallet(ctx, "alice")
			if w.Available != tc.wantAvail || w.Reserved != tc.wantRes {
				t.Fatalf("wallet %+v, want {%d,%d}", w, tc.wantAvail, tc.wantRes)
			}
			// Settling again is a no-op (idempotent).
			if _, err := s.SettleBet(ctx, "bet1", tc.status, tc.payout); err != nil {
				t.Fatalf("idempotent settle: %v", err)
			}
			w2, _ := s.Wallet(ctx, "alice")
			if w2 != w {
				t.Fatalf("re-settle changed wallet: %+v -> %+v", w, w2)
			}
		})
	}
}

func TestBetsForRoundOnlyAccepted(t *testing.T) {
	ctx := context.Background()
	s := NewMemory()
	s.Credit(ctx, "alice", 1000, "topup")
	s.AcceptBet(ctx, sampleBet("bet1", "k1", 10))
	s.AcceptBet(ctx, sampleBet("bet2", "k2", 10))
	s.SettleBet(ctx, "bet1", BetWon, 65)

	open, err := s.BetsForRound(ctx, "r1")
	if err != nil {
		t.Fatalf("BetsForRound: %v", err)
	}
	if len(open) != 1 || open[0].ID != "bet2" {
		t.Fatalf("expected only bet2 open, got %+v", open)
	}
}
