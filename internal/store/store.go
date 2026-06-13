// Package store is the persistence boundary. The bet gateway and settlement
// engine depend on the Store interface, never on a concrete database, so the
// money-moving logic is tested against an in-memory store and run in production
// against Postgres. Atomicity and idempotency are the store's responsibility.
package store

import (
	"context"
	"time"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/wallet"
)

// BetStatus is a bet's lifecycle status.
type BetStatus string

const (
	BetAccepted BetStatus = "ACCEPTED"
	BetWon      BetStatus = "WON"
	BetLost     BetStatus = "LOST"
	BetVoid     BetStatus = "VOID"
)

// IsTerminal reports whether the status is a settled state.
func (s BetStatus) IsTerminal() bool { return s == BetWon || s == BetLost || s == BetVoid }

// Bet is a persisted wager. AcceptedOdds is the effective price (the product of
// the per-selection odds for a combo); it is immutable after acceptance (BET-8).
type Bet struct {
	ID           string             `json:"id"`
	BettorID     string             `json:"bettor_id"`
	RoundID      domain.RoundID     `json:"round_id"`
	ClientKey    string             `json:"client_key"`
	Selections   []domain.Selection `json:"selections"`
	Stake        domain.Money       `json:"stake"`
	AcceptedOdds domain.OddsValue   `json:"accepted_odds"`
	Status       BetStatus          `json:"status"`
	Payout       domain.Money       `json:"payout"`
	AcceptedAt   time.Time          `json:"accepted_at"`
	SettledAt    *time.Time         `json:"settled_at,omitempty"`
}

// Store is the persistence interface. All methods are safe for concurrent use.
type Store interface {
	// Wallet returns the bettor's wallet, creating a zeroed one if absent.
	Wallet(ctx context.Context, bettorID string) (wallet.Wallet, error)

	// Credit adds play money to a bettor's Available balance atomically.
	Credit(ctx context.Context, bettorID string, amount domain.Money, ref string) (wallet.Wallet, error)

	// AcceptBet atomically reserves the stake (WALLET-3) and persists the bet,
	// idempotent on (BettorID, ClientKey) (BET-7). The returned bool is true on
	// an idempotent replay (the original bet is returned, no re-debit). It
	// returns wallet.ErrInsufficient if Available < stake (BET-2b).
	AcceptBet(ctx context.Context, b Bet) (Bet, bool, error)

	// BetsForRound returns the still-accepted bets on a round (for settlement).
	BetsForRound(ctx context.Context, roundID domain.RoundID) ([]Bet, error)

	// SettleBet atomically applies the settlement wallet mutation for the bet's
	// terminal status (WALLET-4..6) and records it. Settling an already-terminal
	// bet is a no-op (idempotent), returning the existing bet.
	SettleBet(ctx context.Context, betID string, status BetStatus, payout domain.Money) (Bet, error)

	// BetsForBettor returns a bettor's bets, newest first (history).
	BetsForBettor(ctx context.Context, bettorID string) ([]Bet, error)

	// Ledger returns a bettor's wallet ledger entries in order (history).
	Ledger(ctx context.Context, bettorID string) ([]wallet.Entry, error)
}
