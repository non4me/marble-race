// Package wallet holds the pure two-balance wallet model (WALLET-1..8). It is
// persistence-agnostic: every mutation returns the new wallet plus the ledger
// entry that records it, and rejects any move that would drive a balance
// negative. The store layer is responsible for applying these atomically.
package wallet

import (
	"errors"
	"fmt"

	"github.com/vt/marble-race-betting/internal/domain"
)

// Wallet has two non-negative balances (WALLET-1). Both are integer minor units.
type Wallet struct {
	Available domain.Money `json:"available"`
	Reserved  domain.Money `json:"reserved"`
}

// Total is Available + Reserved (WALLET-2).
func (w Wallet) Total() domain.Money { return w.Available + w.Reserved }

// LedgerKind labels a wallet mutation in the ledger (WALLET-7).
type LedgerKind string

const (
	LedgerCredit     LedgerKind = "CREDIT"      // play-money top-up
	LedgerReserve    LedgerKind = "BET_RESERVE" // WALLET-3
	LedgerSettleWin  LedgerKind = "SETTLE_WIN"  // WALLET-4
	LedgerSettleLoss LedgerKind = "SETTLE_LOSS" // WALLET-5
	LedgerSettleVoid LedgerKind = "SETTLE_VOID" // WALLET-6
)

// Entry is the record produced by every mutation (WALLET-7). DeltaAvailable and
// DeltaReserved are signed; the resulting balances are also captured for audit.
type Entry struct {
	Kind           LedgerKind   `json:"kind"`
	DeltaAvailable domain.Money `json:"delta_available"`
	DeltaReserved  domain.Money `json:"delta_reserved"`
	Available      domain.Money `json:"available"`
	Reserved       domain.Money `json:"reserved"`
	Ref            string       `json:"ref,omitempty"` // bet id, etc.
}

// ErrInsufficient is returned when a mutation would make a balance negative
// (WALLET-8).
var ErrInsufficient = errors.New("insufficient balance")

// Credit adds play money to Available (demo top-up).
func (w Wallet) Credit(amount domain.Money, ref string) (Wallet, Entry, error) {
	if amount < 0 {
		return w, Entry{}, fmt.Errorf("%w: negative credit", ErrInsufficient)
	}
	nw := Wallet{Available: w.Available + amount, Reserved: w.Reserved}
	return nw, entry(LedgerCredit, amount, 0, nw, ref), nil
}

// Reserve moves stake from Available to Reserved on bet acceptance (WALLET-3).
func (w Wallet) Reserve(stake domain.Money, ref string) (Wallet, Entry, error) {
	if stake <= 0 {
		return w, Entry{}, fmt.Errorf("%w: non-positive stake", ErrInsufficient)
	}
	avail, err := w.Available.Sub(stake)
	if err != nil {
		return w, Entry{}, fmt.Errorf("%w: available %d < stake %d", ErrInsufficient, w.Available, stake)
	}
	nw := Wallet{Available: avail, Reserved: w.Reserved + stake}
	return nw, entry(LedgerReserve, -stake, stake, nw, ref), nil
}

// SettleWin releases the stake and credits the payout (WALLET-4).
func (w Wallet) SettleWin(stake, payout domain.Money, ref string) (Wallet, Entry, error) {
	res, err := w.Reserved.Sub(stake)
	if err != nil {
		return w, Entry{}, fmt.Errorf("%w: reserved %d < stake %d", ErrInsufficient, w.Reserved, stake)
	}
	nw := Wallet{Available: w.Available + payout, Reserved: res}
	return nw, entry(LedgerSettleWin, payout, -stake, nw, ref), nil
}

// SettleLoss releases the stake with no credit (WALLET-5).
func (w Wallet) SettleLoss(stake domain.Money, ref string) (Wallet, Entry, error) {
	res, err := w.Reserved.Sub(stake)
	if err != nil {
		return w, Entry{}, fmt.Errorf("%w: reserved %d < stake %d", ErrInsufficient, w.Reserved, stake)
	}
	nw := Wallet{Available: w.Available, Reserved: res}
	return nw, entry(LedgerSettleLoss, 0, -stake, nw, ref), nil
}

// SettleVoid returns the stake to Available (WALLET-6).
func (w Wallet) SettleVoid(stake domain.Money, ref string) (Wallet, Entry, error) {
	res, err := w.Reserved.Sub(stake)
	if err != nil {
		return w, Entry{}, fmt.Errorf("%w: reserved %d < stake %d", ErrInsufficient, w.Reserved, stake)
	}
	nw := Wallet{Available: w.Available + stake, Reserved: res}
	return nw, entry(LedgerSettleVoid, stake, -stake, nw, ref), nil
}

func entry(kind LedgerKind, dAvail, dRes domain.Money, nw Wallet, ref string) Entry {
	return Entry{
		Kind:           kind,
		DeltaAvailable: dAvail,
		DeltaReserved:  dRes,
		Available:      nw.Available,
		Reserved:       nw.Reserved,
		Ref:            ref,
	}
}
