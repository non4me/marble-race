package store

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/wallet"
)

//go:embed migrations/0001_init.sql
var schemaSQL string

// Postgres is the production Store. Each money-moving method runs in a
// transaction that locks the wallet row FOR UPDATE, applies the same pure
// wallet function the in-memory store uses, and writes the new balances plus a
// ledger entry. The locked row is the durable analogue of Memory's mutex.
type Postgres struct {
	pool *pgxpool.Pool
}

// NewPostgres wraps an existing pool.
func NewPostgres(pool *pgxpool.Pool) *Postgres { return &Postgres{pool: pool} }

// Migrate applies the schema. It is idempotent (every statement is IF NOT EXISTS).
func (p *Postgres) Migrate(ctx context.Context) error {
	_, err := p.pool.Exec(ctx, schemaSQL)
	return err
}

// lockWallet locks the bettor's wallet row, creating a zeroed one if absent, and
// returns the current balances. The no-op DO UPDATE forces a row lock even when
// the row already exists.
func lockWallet(ctx context.Context, tx pgx.Tx, bettorID string) (wallet.Wallet, error) {
	var w wallet.Wallet
	err := tx.QueryRow(ctx, `
		INSERT INTO wallets (bettor_id) VALUES ($1)
		ON CONFLICT (bettor_id) DO UPDATE SET available = wallets.available
		RETURNING available, reserved`, bettorID).Scan(&w.Available, &w.Reserved)
	return w, err
}

// applyEntry writes the new wallet balances and appends the ledger entry.
func applyEntry(ctx context.Context, tx pgx.Tx, bettorID string, w wallet.Wallet, e wallet.Entry) error {
	if _, err := tx.Exec(ctx,
		`UPDATE wallets SET available = $2, reserved = $3 WHERE bettor_id = $1`,
		bettorID, w.Available, w.Reserved); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO ledger_entries
			(bettor_id, kind, delta_available, delta_reserved, available, reserved, ref)
		VALUES ($1,$2,$3,$4,$5,$6,$7)`,
		bettorID, e.Kind, e.DeltaAvailable, e.DeltaReserved, e.Available, e.Reserved, e.Ref)
	return err
}

func (p *Postgres) Wallet(ctx context.Context, bettorID string) (wallet.Wallet, error) {
	var w wallet.Wallet
	err := p.pool.QueryRow(ctx,
		`SELECT available, reserved FROM wallets WHERE bettor_id = $1`, bettorID).
		Scan(&w.Available, &w.Reserved)
	if errors.Is(err, pgx.ErrNoRows) {
		return wallet.Wallet{}, nil
	}
	return w, err
}

func (p *Postgres) Credit(ctx context.Context, bettorID string, amount domain.Money, ref string) (wallet.Wallet, error) {
	var nw wallet.Wallet
	err := p.inTx(ctx, func(tx pgx.Tx) error {
		w, err := lockWallet(ctx, tx, bettorID)
		if err != nil {
			return err
		}
		var e wallet.Entry
		if nw, e, err = w.Credit(amount, ref); err != nil {
			return err
		}
		return applyEntry(ctx, tx, bettorID, nw, e)
	})
	return nw, err
}

func (p *Postgres) AcceptBet(ctx context.Context, b Bet) (Bet, bool, error) {
	var (
		out    Bet
		replay bool
	)
	err := p.inTx(ctx, func(tx pgx.Tx) error {
		// Idempotent replay (BET-7): return the original without re-debiting.
		existing, found, err := scanBetByKey(ctx, tx, b.BettorID, b.ClientKey)
		if err != nil {
			return err
		}
		if found {
			out, replay = existing, true
			return nil
		}

		w, err := lockWallet(ctx, tx, b.BettorID)
		if err != nil {
			return err
		}
		nw, e, err := w.Reserve(b.Stake, b.ID) // wallet.ErrInsufficient on overdraw (BET-2b)
		if err != nil {
			return err
		}
		if err := applyEntry(ctx, tx, b.BettorID, nw, e); err != nil {
			return err
		}

		b.Status = BetAccepted
		b.AcceptedAt = time.Now().UTC()
		sel, err := json.Marshal(b.Selections)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO bets
				(id, bettor_id, round_id, client_key, selections, stake, accepted_odds, status, payout, accepted_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,$9)`,
			b.ID, b.BettorID, b.RoundID, b.ClientKey, sel, b.Stake, b.AcceptedOdds, b.Status, b.AcceptedAt); err != nil {
			return err
		}
		out = b
		return nil
	})
	return out, replay, err
}

func (p *Postgres) BetsForRound(ctx context.Context, roundID domain.RoundID) ([]Bet, error) {
	rows, err := p.pool.Query(ctx,
		betSelect+` WHERE round_id = $1 AND status = $2 ORDER BY id`,
		roundID, BetAccepted)
	if err != nil {
		return nil, err
	}
	return scanBets(rows)
}

func (p *Postgres) SettleBet(ctx context.Context, betID string, status BetStatus, payout domain.Money) (Bet, error) {
	if !status.IsTerminal() {
		return Bet{}, fmt.Errorf("settle status %q is not terminal", status)
	}
	var out Bet
	err := p.inTx(ctx, func(tx pgx.Tx) error {
		b, found, err := scanBetByID(ctx, tx, betID)
		if err != nil {
			return err
		}
		if !found {
			return fmt.Errorf("bet %s not found", betID)
		}
		if b.Status.IsTerminal() {
			out = b // idempotent: already settled
			return nil
		}

		w, err := lockWallet(ctx, tx, b.BettorID)
		if err != nil {
			return err
		}
		var (
			nw          wallet.Wallet
			e           wallet.Entry
			finalPayout = payout
		)
		switch status {
		case BetWon:
			nw, e, err = w.SettleWin(b.Stake, payout, b.ID)
		case BetLost:
			nw, e, err = w.SettleLoss(b.Stake, b.ID)
			finalPayout = 0
		case BetVoid:
			nw, e, err = w.SettleVoid(b.Stake, b.ID)
			finalPayout = 0
		}
		if err != nil {
			return err
		}
		if err := applyEntry(ctx, tx, b.BettorID, nw, e); err != nil {
			return err
		}

		now := time.Now().UTC()
		if _, err := tx.Exec(ctx,
			`UPDATE bets SET status = $2, payout = $3, settled_at = $4 WHERE id = $1`,
			betID, status, finalPayout, now); err != nil {
			return err
		}
		b.Status, b.Payout, b.SettledAt = status, finalPayout, &now
		out = b
		return nil
	})
	return out, err
}

func (p *Postgres) BetsForBettor(ctx context.Context, bettorID string) ([]Bet, error) {
	rows, err := p.pool.Query(ctx,
		betSelect+` WHERE bettor_id = $1 ORDER BY accepted_at DESC, id`, bettorID)
	if err != nil {
		return nil, err
	}
	return scanBets(rows)
}

func (p *Postgres) Ledger(ctx context.Context, bettorID string) ([]wallet.Entry, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT kind, delta_available, delta_reserved, available, reserved, ref
		FROM ledger_entries WHERE bettor_id = $1 ORDER BY id`, bettorID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []wallet.Entry
	for rows.Next() {
		var e wallet.Entry
		if err := rows.Scan(&e.Kind, &e.DeltaAvailable, &e.DeltaReserved, &e.Available, &e.Reserved, &e.Ref); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// inTx runs fn in a transaction, committing on success and rolling back on error.
func (p *Postgres) inTx(ctx context.Context, fn func(pgx.Tx) error) error {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		_ = tx.Rollback(ctx)
		return err
	}
	return tx.Commit(ctx)
}

const betSelect = `
	SELECT id, bettor_id, round_id, client_key, selections, stake,
	       accepted_odds, status, payout, accepted_at, settled_at
	FROM bets`

func scanBetByKey(ctx context.Context, tx pgx.Tx, bettorID, clientKey string) (Bet, bool, error) {
	return scanOneBet(tx.QueryRow(ctx, betSelect+` WHERE bettor_id = $1 AND client_key = $2`, bettorID, clientKey))
}

func scanBetByID(ctx context.Context, tx pgx.Tx, betID string) (Bet, bool, error) {
	return scanOneBet(tx.QueryRow(ctx, betSelect+` WHERE id = $1 FOR UPDATE`, betID))
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanOneBet(row rowScanner) (Bet, bool, error) {
	b, err := scanBet(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return Bet{}, false, nil
	}
	if err != nil {
		return Bet{}, false, err
	}
	return b, true, nil
}

func scanBets(rows pgx.Rows) ([]Bet, error) {
	defer rows.Close()
	var out []Bet
	for rows.Next() {
		b, err := scanBet(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

func scanBet(row rowScanner) (Bet, error) {
	var (
		b   Bet
		sel []byte
	)
	if err := row.Scan(&b.ID, &b.BettorID, &b.RoundID, &b.ClientKey, &sel,
		&b.Stake, &b.AcceptedOdds, &b.Status, &b.Payout, &b.AcceptedAt, &b.SettledAt); err != nil {
		return Bet{}, err
	}
	if err := json.Unmarshal(sel, &b.Selections); err != nil {
		return Bet{}, err
	}
	return b, nil
}
