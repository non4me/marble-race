package store

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/wallet"
)

// Compile-time proof that both implementations satisfy the Store contract.
var (
	_ Store = (*Memory)(nil)
	_ Store = (*Postgres)(nil)
)

// newPG dials DATABASE_URL, migrates, and truncates the tables so each test
// starts clean. It skips when DATABASE_URL is unset (the default in CI/local).
func newPG(t *testing.T) (*Postgres, context.Context) {
	t.Helper()
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		t.Skip("DATABASE_URL not set; skipping Postgres integration test")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)

	pg := NewPostgres(pool)
	if err := pg.Migrate(ctx); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE bets, ledger_entries, wallets`); err != nil {
		t.Fatalf("truncate: %v", err)
	}
	return pg, ctx
}

func TestPostgresAcceptReserveAndIdempotency(t *testing.T) {
	pg, ctx := newPG(t)
	if _, err := pg.Credit(ctx, "alice", 100, "topup"); err != nil {
		t.Fatalf("Credit: %v", err)
	}

	first, replay, err := pg.AcceptBet(ctx, sampleBet("bet1", "k1", 40))
	if err != nil {
		t.Fatalf("AcceptBet: %v", err)
	}
	if replay || first.Status != BetAccepted || first.AcceptedAt.IsZero() {
		t.Fatalf("unexpected first accept: replay=%v bet=%+v", replay, first)
	}
	if w, _ := pg.Wallet(ctx, "alice"); w.Available != 60 || w.Reserved != 40 {
		t.Fatalf("wallet %+v, want {60,40}", w)
	}

	// Same client key, different id/stake: must replay the original, no re-debit.
	again, replay, err := pg.AcceptBet(ctx, sampleBet("bet2", "k1", 999))
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	if !replay || again.ID != first.ID {
		t.Fatalf("retry not a replay of original: replay=%v id=%s", replay, again.ID)
	}
	if w, _ := pg.Wallet(ctx, "alice"); w.Available != 60 || w.Reserved != 40 {
		t.Fatalf("wallet re-debited: %+v", w)
	}
}

func TestPostgresInsufficient(t *testing.T) {
	pg, ctx := newPG(t)
	pg.Credit(ctx, "alice", 30, "topup")
	if _, _, err := pg.AcceptBet(ctx, sampleBet("bet1", "k", 40)); !errors.Is(err, wallet.ErrInsufficient) {
		t.Fatalf("want ErrInsufficient, got %v", err)
	}
	if w, _ := pg.Wallet(ctx, "alice"); w.Available != 30 || w.Reserved != 0 {
		t.Fatalf("rejected bet changed wallet: %+v", w)
	}
}

func TestPostgresSettle(t *testing.T) {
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
			pg, ctx := newPG(t)
			pg.Credit(ctx, "alice", 100, "topup")
			pg.AcceptBet(ctx, sampleBet("bet1", "k", 40))

			b, err := pg.SettleBet(ctx, "bet1", tc.status, tc.payout)
			if err != nil {
				t.Fatalf("SettleBet: %v", err)
			}
			if b.Status != tc.status || b.SettledAt == nil {
				t.Fatalf("settled bet wrong: %+v", b)
			}
			w, _ := pg.Wallet(ctx, "alice")
			if w.Available != tc.wantAvail || w.Reserved != tc.wantRes {
				t.Fatalf("wallet %+v, want {%d,%d}", w, tc.wantAvail, tc.wantRes)
			}
			// Idempotent re-settle.
			if _, err := pg.SettleBet(ctx, "bet1", tc.status, tc.payout); err != nil {
				t.Fatalf("re-settle: %v", err)
			}
			if w2, _ := pg.Wallet(ctx, "alice"); w2 != w {
				t.Fatalf("re-settle changed wallet: %+v -> %+v", w, w2)
			}
		})
	}
}

func TestPostgresBetsForRoundOnlyAccepted(t *testing.T) {
	pg, ctx := newPG(t)
	pg.Credit(ctx, "alice", 1000, "topup")
	pg.AcceptBet(ctx, sampleBet("bet1", "k1", 10))
	pg.AcceptBet(ctx, sampleBet("bet2", "k2", 10))
	pg.SettleBet(ctx, "bet1", BetWon, 65)

	open, err := pg.BetsForRound(ctx, "r1")
	if err != nil {
		t.Fatalf("BetsForRound: %v", err)
	}
	if len(open) != 1 || open[0].ID != "bet2" {
		t.Fatalf("expected only bet2 open, got %+v", open)
	}
}
