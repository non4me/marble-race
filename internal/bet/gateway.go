// Package bet implements the bet acceptance gateway (BET-1..9). It validates a
// submission against the round's acceptance state and current odds, then hands
// a fully-formed bet to the Store, which moves money atomically and idempotently.
// All non-acceptances are typed Rejections with no monetary side effects.
package bet

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/store"
	"github.com/vt/marble-race-betting/internal/wallet"
)

// Book is the gateway's read-only view of live rounds: whether a round still
// accepts pre-race bets and the current binding odds for a selection.
type Book interface {
	// Accepts reports whether the round is in a bet-acceptance state (BETTING_OPEN).
	Accepts(roundID domain.RoundID) bool
	// Odds returns the current odds for a selection in a round, or false if the
	// selection is not offered.
	Odds(roundID domain.RoundID, sel domain.Selection) (domain.OddsValue, bool)
}

// SelectionBet is one leg of a submission: the selection plus the odds the
// bettor saw when they picked it (ODDS-6).
type SelectionBet struct {
	Selection     domain.Selection `json:"selection"`
	DisplayedOdds domain.OddsValue `json:"displayed_odds"`
}

// Request is a bet submission (BET-1).
type Request struct {
	BettorID   string         `json:"bettor_id"`
	RoundID    domain.RoundID `json:"round_id"`
	ClientKey  string         `json:"client_key"`
	Stake      domain.Money   `json:"stake"`
	Currency   string         `json:"currency"`
	Selections []SelectionBet `json:"selections"`
}

// Receipt is the result of a successful acceptance.
type Receipt struct {
	Bet    store.Bet `json:"bet"`
	Replay bool      `json:"replay"` // true if returned by idempotent retry (BET-7)
}

// Config tunes acceptance policy.
type Config struct {
	// SlippageTolerance is the max absolute odds difference (hundredths) allowed
	// between displayed and current odds, per market code (ODDS-7). A market not
	// present uses DefaultSlippage.
	SlippageTolerance map[string]domain.OddsValue
	DefaultSlippage   domain.OddsValue
	// SingleBetMax caps a single stake (a simplified LIMIT-1). Zero disables it.
	SingleBetMax domain.Money
}

// DefaultConfig returns demo acceptance policy: 10-cent slippage tolerance and a
// generous single-bet cap.
func DefaultConfig() Config {
	return Config{
		SlippageTolerance: map[string]domain.OddsValue{},
		DefaultSlippage:   10, // 0.10 in decimal odds
		SingleBetMax:      1000000,
	}
}

func (c Config) tolerance(market string) domain.OddsValue {
	if v, ok := c.SlippageTolerance[market]; ok {
		return v
	}
	return c.DefaultSlippage
}

// Gateway accepts bets against a Store and a live-round Book.
type Gateway struct {
	store store.Store
	book  Book
	cfg   Config
}

// New builds a Gateway.
func New(s store.Store, b Book, cfg Config) *Gateway {
	return &Gateway{store: s, book: b, cfg: cfg}
}

// Accept validates and accepts a bet, or returns a typed *Rejection.
func (g *Gateway) Accept(ctx context.Context, req Request) (Receipt, error) {
	if err := g.validateShape(req); err != nil {
		return Receipt{}, err
	}
	if !g.book.Accepts(req.RoundID) {
		return Receipt{}, reject(ReasonRoundNotAccepting, "round %s is not accepting bets", req.RoundID)
	}
	if g.cfg.SingleBetMax > 0 && req.Stake > g.cfg.SingleBetMax {
		return Receipt{}, reject(ReasonLimitExceeded, "stake %d exceeds single-bet maximum %d", req.Stake, g.cfg.SingleBetMax)
	}

	// msg 1653: one bet per market per (bettor, round). Outcomes within a
	// market are mutually exclusive (ODD vs EVEN, WINNER:marble_N), so
	// allowing parallel bets on the same market is incoherent. Idempotent
	// retries (same ClientKey) are still permitted — the AcceptBet store
	// call short-circuits and returns the original receipt.
	newMarkets := make(map[string]struct{}, len(req.Selections))
	for _, leg := range req.Selections {
		newMarkets[leg.Selection.Market] = struct{}{}
	}
	existing, err := g.store.BetsForBettor(ctx, req.BettorID)
	if err != nil {
		return Receipt{}, err
	}
	for _, b := range existing {
		if b.RoundID != req.RoundID || b.Status != store.BetAccepted {
			continue
		}
		if b.ClientKey == req.ClientKey {
			// idempotent retry — AcceptBet will reuse the existing record
			continue
		}
		for _, sel := range b.Selections {
			if _, dup := newMarkets[sel.Market]; dup {
				return Receipt{}, reject(ReasonMarketAlreadyBet,
					"bettor %s already has an active bet on market %s in round %s",
					req.BettorID, sel.Market, req.RoundID)
			}
		}
	}

	// Validate each leg against current odds (ODDS-7) and accumulate the
	// effective combo odds as the product of decimal odds (BET-6).
	effectiveDecimal := 1.0
	selections := make([]domain.Selection, 0, len(req.Selections))
	for _, leg := range req.Selections {
		current, ok := g.book.Odds(req.RoundID, leg.Selection)
		if !ok {
			return Receipt{}, reject(ReasonUnknownSelection, "%s not offered on round %s", leg.Selection, req.RoundID)
		}
		if diff := current - leg.DisplayedOdds; abs(diff) > g.cfg.tolerance(leg.Selection.Market) {
			return Receipt{}, reject(ReasonSlippageExceeded,
				"%s odds moved %s->%s beyond tolerance", leg.Selection, leg.DisplayedOdds, current)
		}
		// Bind at the displayed odds (ODDS-6).
		effectiveDecimal *= leg.DisplayedOdds.Float()
		selections = append(selections, leg.Selection)
	}

	b := store.Bet{
		ID:           newBetID(),
		BettorID:     req.BettorID,
		RoundID:      req.RoundID,
		ClientKey:    req.ClientKey,
		Selections:   selections,
		Stake:        req.Stake,
		AcceptedOdds: domain.NewOdds(effectiveDecimal),
	}

	persisted, replay, err := g.store.AcceptBet(ctx, b)
	if err != nil {
		if errors.Is(err, wallet.ErrInsufficient) {
			return Receipt{}, reject(ReasonInsufficientFunds, "available balance below stake %d", req.Stake)
		}
		return Receipt{}, err
	}
	return Receipt{Bet: persisted, Replay: replay}, nil
}

func (g *Gateway) validateShape(req Request) error {
	switch {
	case req.BettorID == "":
		return reject(ReasonInvalidRequest, "missing bettor_id")
	case req.RoundID == "":
		return reject(ReasonInvalidRequest, "missing round_id")
	case req.ClientKey == "":
		return reject(ReasonInvalidRequest, "missing client_key")
	case req.Currency == "":
		return reject(ReasonInvalidRequest, "missing currency")
	case req.Stake <= 0:
		return reject(ReasonInvalidRequest, "stake must be positive")
	case len(req.Selections) == 0:
		return reject(ReasonInvalidRequest, "no selections")
	}
	return nil
}

func abs(v domain.OddsValue) domain.OddsValue {
	if v < 0 {
		return -v
	}
	return v
}

// newBetID returns a random 128-bit hex identifier.
func newBetID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}
