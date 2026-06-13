package bet

import (
	"context"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/store"
)

// fakeBook is a controllable Book for tests.
type fakeBook struct {
	accepts bool
	odds    map[string]domain.OddsValue // selection.String() -> current odds
}

func (b *fakeBook) Accepts(domain.RoundID) bool { return b.accepts }
func (b *fakeBook) Odds(_ domain.RoundID, sel domain.Selection) (domain.OddsValue, bool) {
	o, ok := b.odds[sel.String()]
	return o, ok
}

func newFixture() (*Gateway, *store.Memory, *fakeBook) {
	s := store.NewMemory()
	s.Credit(context.Background(), "alice", 100, "topup")
	book := &fakeBook{
		accepts: true,
		odds: map[string]domain.OddsValue{
			"WINNER:marble_3": 650,
			"TOP_3:marble_3":  180,
		},
	}
	cfg := DefaultConfig()
	cfg.DefaultSlippage = 0 // strict, like the spec scenario
	return New(s, book, cfg), s, book
}

func baseReq() Request {
	return Request{
		BettorID:  "alice",
		RoundID:   "r1",
		ClientKey: "key-1",
		Stake:     10,
		Currency:  "PLN",
		Selections: []SelectionBet{
			{Selection: domain.Selection{Market: "WINNER", Outcome: "marble_3"}, DisplayedOdds: 650},
		},
	}
}

func TestAcceptHappyPath(t *testing.T) {
	g, s, _ := newFixture()
	rec, err := g.Accept(context.Background(), baseReq())
	if err != nil {
		t.Fatalf("Accept: %v", err)
	}
	if rec.Replay {
		t.Fatal("first accept not a replay")
	}
	if rec.Bet.AcceptedOdds != 650 {
		t.Fatalf("accepted odds %d, want 650", rec.Bet.AcceptedOdds)
	}
	w, _ := s.Wallet(context.Background(), "alice")
	if w.Available != 90 || w.Reserved != 10 {
		t.Fatalf("wallet %+v, want {90,10}", w)
	}
}

func TestAcceptCombosMultiplyOdds(t *testing.T) {
	g, _, _ := newFixture()
	req := baseReq()
	req.Selections = append(req.Selections, SelectionBet{
		Selection: domain.Selection{Market: "TOP_3", Outcome: "marble_3"}, DisplayedOdds: 180,
	})
	rec, err := g.Accept(context.Background(), req)
	if err != nil {
		t.Fatalf("Accept combo: %v", err)
	}
	// 6.50 * 1.80 = 11.70 -> 1170
	if rec.Bet.AcceptedOdds != 1170 {
		t.Fatalf("combo odds %d, want 1170", rec.Bet.AcceptedOdds)
	}
}

func TestRejectSlippage(t *testing.T) {
	g, s, _ := newFixture()
	req := baseReq()
	req.Selections[0].DisplayedOdds = 710 // displayed 7.10 vs current 6.50, tol 0
	_, err := g.Accept(context.Background(), req)
	if ReasonOf(err) != ReasonSlippageExceeded {
		t.Fatalf("want SLIPPAGE_EXCEEDED, got %v", err)
	}
	// No monetary change (BET-5).
	w, _ := s.Wallet(context.Background(), "alice")
	if w.Available != 100 {
		t.Fatalf("rejected bet changed wallet: %+v", w)
	}
}

func TestRejectRoundNotAccepting(t *testing.T) {
	g, _, book := newFixture()
	book.accepts = false
	if got := ReasonOf(must(g.Accept(context.Background(), baseReq()))); got != ReasonRoundNotAccepting {
		t.Fatalf("want ROUND_NOT_ACCEPTING, got %q", got)
	}
}

func TestRejectUnknownSelection(t *testing.T) {
	g, _, _ := newFixture()
	req := baseReq()
	req.Selections[0].Selection = domain.Selection{Market: "WINNER", Outcome: "marble_99"}
	if got := ReasonOf(must(g.Accept(context.Background(), req))); got != ReasonUnknownSelection {
		t.Fatalf("want UNKNOWN_SELECTION, got %q", got)
	}
}

func TestRejectInsufficientFunds(t *testing.T) {
	g, _, _ := newFixture()
	req := baseReq()
	req.Stake = 500 // more than the 100 credited
	if got := ReasonOf(must(g.Accept(context.Background(), req))); got != ReasonInsufficientFunds {
		t.Fatalf("want INSUFFICIENT_FUNDS, got %q", got)
	}
}

func TestRejectLimitExceeded(t *testing.T) {
	s := store.NewMemory()
	s.Credit(context.Background(), "alice", 1000000, "topup")
	book := &fakeBook{accepts: true, odds: map[string]domain.OddsValue{"WINNER:marble_3": 650}}
	cfg := DefaultConfig()
	cfg.SingleBetMax = 50
	g := New(s, book, cfg)
	req := baseReq()
	req.Stake = 100
	if got := ReasonOf(must(g.Accept(context.Background(), req))); got != ReasonLimitExceeded {
		t.Fatalf("want LIMIT_EXCEEDED, got %q", got)
	}
}

func TestRejectInvalidShape(t *testing.T) {
	g, _, _ := newFixture()
	req := baseReq()
	req.Stake = 0
	if got := ReasonOf(must(g.Accept(context.Background(), req))); got != ReasonInvalidRequest {
		t.Fatalf("want INVALID_REQUEST, got %q", got)
	}
}

func TestAcceptIdempotentRetry(t *testing.T) {
	g, s, _ := newFixture()
	first, err := g.Accept(context.Background(), baseReq())
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	second, err := g.Accept(context.Background(), baseReq()) // same client key
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	if !second.Replay {
		t.Fatal("retry must be a replay")
	}
	if second.Bet.ID != first.Bet.ID {
		t.Fatal("retry must return original bet")
	}
	w, _ := s.Wallet(context.Background(), "alice")
	if w.Available != 90 {
		t.Fatalf("retry re-debited: %+v", w)
	}
}

// must returns the error from an Accept call, discarding the receipt.
func must(_ Receipt, err error) error { return err }
