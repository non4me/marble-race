// Package settle resolves a round's accepted bets against its race outcome and
// applies the money moves through the Store. It is a pure service: it owns no
// lifecycle state and is driven by the orchestrator, which calls SettleRound
// once a round reaches SETTLED (with the outcome) or VOID (with a nil outcome).
//
// Settlement rules (SETTLE-1..4):
//   - A bet wins only if every selection (leg) wins; payout = stake * accepted
//     odds, where the combo's accepted odds is already the product of its legs.
//   - Any losing leg loses the whole bet.
//   - A nil outcome (voided round) refunds every bet's stake.
//   - A leg that cannot be resolved voids that bet (refund), so a bad market
//     definition never costs a bettor their stake.
package settle

import (
	"context"
	"fmt"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/markets"
	"github.com/vt/marble-race-betting/internal/sim"
	"github.com/vt/marble-race-betting/internal/store"
)

// Engine settles rounds against a Store using a market Catalog to resolve legs.
type Engine struct {
	store store.Store
	cat   *markets.Catalog
}

// New builds a settlement Engine.
func New(s store.Store, cat *markets.Catalog) *Engine {
	return &Engine{store: s, cat: cat}
}

// Summary reports the result of settling one round.
type Summary struct {
	RoundID domain.RoundID
	Won     int
	Lost    int
	Void    int
}

// SettleRound settles every still-accepted bet on the round. A nil outcome
// voids all bets (the round was voided). It is idempotent: bets the store has
// already moved to a terminal status are returned unchanged and not recounted.
func (e *Engine) SettleRound(ctx context.Context, roundID domain.RoundID, outcome *sim.Outcome) (Summary, error) {
	return e.settleWhere(ctx, roundID, outcome, func(store.Bet) bool { return true })
}

// SettleInRunning settles, mid-race, only the still-accepted bets whose every
// leg is an in-running market (SETTLE-2). Pre-race and mixed-kind bets are left
// untouched for the finish, where their in-running legs also resolve correctly
// against the full outcome. It is idempotent: BetsForRound returns only accepted
// bets, so the finish settlement never re-touches what was settled here.
func (e *Engine) SettleInRunning(ctx context.Context, roundID domain.RoundID, outcome *sim.Outcome) (Summary, error) {
	return e.settleWhere(ctx, roundID, outcome, e.allLegsInRunning)
}

// allLegsInRunning reports whether every leg of b is an in-running market.
func (e *Engine) allLegsInRunning(b store.Bet) bool {
	if len(b.Selections) == 0 {
		return false
	}
	for _, sel := range b.Selections {
		if k, ok := e.cat.KindOf(sel.Market); !ok || k != markets.InRunning {
			return false
		}
	}
	return true
}

// settleWhere settles the accepted bets matching want, applying each one's money
// move and tallying the summary.
func (e *Engine) settleWhere(ctx context.Context, roundID domain.RoundID, outcome *sim.Outcome, want func(store.Bet) bool) (Summary, error) {
	bets, err := e.store.BetsForRound(ctx, roundID)
	if err != nil {
		return Summary{}, fmt.Errorf("settle %s: load bets: %w", roundID, err)
	}

	sum := Summary{RoundID: roundID}
	for _, b := range bets {
		if !want(b) {
			continue
		}
		status, payout := e.resolveBet(b, outcome)
		if _, err := e.store.SettleBet(ctx, b.ID, status, payout); err != nil {
			return sum, fmt.Errorf("settle %s: bet %s: %w", roundID, b.ID, err)
		}
		switch status {
		case store.BetWon:
			sum.Won++
		case store.BetLost:
			sum.Lost++
		case store.BetVoid:
			sum.Void++
		}
	}
	return sum, nil
}

// resolveBet decides a single bet's terminal status and payout.
func (e *Engine) resolveBet(b store.Bet, outcome *sim.Outcome) (store.BetStatus, domain.Money) {
	if outcome == nil {
		return store.BetVoid, 0 // voided round: refund stake (WALLET-6)
	}
	for _, sel := range b.Selections {
		res, err := e.cat.Resolve(sel, *outcome)
		if err != nil {
			return store.BetVoid, 0 // unresolvable leg: refund rather than confiscate
		}
		if res != markets.Win {
			return store.BetLost, 0 // any losing leg loses the combo (SETTLE-2)
		}
	}
	return store.BetWon, b.AcceptedOdds.Payout(b.Stake)
}
