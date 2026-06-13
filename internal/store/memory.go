package store

import (
	"context"
	"fmt"
	"sort"
	"sync"
	"time"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/wallet"
)

// Memory is an in-memory Store for tests and local development. A single mutex
// makes each method a serial critical section, which is the in-process analogue
// of the SELECT FOR UPDATE transaction the Postgres store uses.
type Memory struct {
	mu      sync.Mutex
	now     func() time.Time
	wallets map[string]wallet.Wallet
	ledger  map[string][]wallet.Entry
	bets    map[string]Bet    // betID -> bet
	byKey   map[string]string // bettorID|clientKey -> betID (idempotency)
}

// NewMemory creates an empty in-memory store using the wall clock.
func NewMemory() *Memory {
	return &Memory{
		now:     time.Now,
		wallets: make(map[string]wallet.Wallet),
		ledger:  make(map[string][]wallet.Entry),
		bets:    make(map[string]Bet),
		byKey:   make(map[string]string),
	}
}

func idemKey(bettorID, clientKey string) string { return bettorID + "|" + clientKey }

func (m *Memory) Wallet(_ context.Context, bettorID string) (wallet.Wallet, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.wallets[bettorID], nil
}

func (m *Memory) Credit(_ context.Context, bettorID string, amount domain.Money, ref string) (wallet.Wallet, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	nw, e, err := m.wallets[bettorID].Credit(amount, ref)
	if err != nil {
		return wallet.Wallet{}, err
	}
	m.wallets[bettorID] = nw
	m.ledger[bettorID] = append(m.ledger[bettorID], e)
	return nw, nil
}

func (m *Memory) AcceptBet(_ context.Context, b Bet) (Bet, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	// Idempotent replay (BET-7): return the original without re-debiting.
	if existingID, ok := m.byKey[idemKey(b.BettorID, b.ClientKey)]; ok {
		return m.bets[existingID], true, nil
	}

	nw, e, err := m.wallets[b.BettorID].Reserve(b.Stake, b.ID)
	if err != nil {
		return Bet{}, false, err // wallet.ErrInsufficient bubbles up (BET-2b)
	}

	b.Status = BetAccepted
	b.AcceptedAt = m.now()
	m.wallets[b.BettorID] = nw
	m.ledger[b.BettorID] = append(m.ledger[b.BettorID], e)
	m.bets[b.ID] = b
	m.byKey[idemKey(b.BettorID, b.ClientKey)] = b.ID
	return b, false, nil
}

func (m *Memory) BetsForRound(_ context.Context, roundID domain.RoundID) ([]Bet, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []Bet
	for _, b := range m.bets {
		if b.RoundID == roundID && b.Status == BetAccepted {
			out = append(out, b)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, nil
}

func (m *Memory) SettleBet(_ context.Context, betID string, status BetStatus, payout domain.Money) (Bet, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	b, ok := m.bets[betID]
	if !ok {
		return Bet{}, fmt.Errorf("bet %s not found", betID)
	}
	if b.Status.IsTerminal() {
		return b, nil // idempotent: already settled
	}
	if !status.IsTerminal() {
		return Bet{}, fmt.Errorf("settle status %q is not terminal", status)
	}

	w := m.wallets[b.BettorID]
	var (
		nw  wallet.Wallet
		e   wallet.Entry
		err error
	)
	switch status {
	case BetWon:
		nw, e, err = w.SettleWin(b.Stake, payout, b.ID)
	case BetLost:
		nw, e, err = w.SettleLoss(b.Stake, b.ID)
		payout = 0
	case BetVoid:
		nw, e, err = w.SettleVoid(b.Stake, b.ID)
		payout = 0
	}
	if err != nil {
		return Bet{}, err
	}

	now := m.now()
	b.Status = status
	b.Payout = payout
	b.SettledAt = &now
	m.wallets[b.BettorID] = nw
	m.ledger[b.BettorID] = append(m.ledger[b.BettorID], e)
	m.bets[betID] = b
	return b, nil
}

func (m *Memory) BetsForBettor(_ context.Context, bettorID string) ([]Bet, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []Bet
	for _, b := range m.bets {
		if b.BettorID == bettorID {
			out = append(out, b)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].AcceptedAt.After(out[j].AcceptedAt) })
	return out, nil
}

func (m *Memory) Ledger(_ context.Context, bettorID string) ([]wallet.Entry, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]wallet.Entry, len(m.ledger[bettorID]))
	copy(out, m.ledger[bettorID])
	return out, nil
}
