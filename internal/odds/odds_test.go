package odds

import (
	"math"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/markets"
	"github.com/vt/marble-race-betting/internal/sim"
)

func TestOddsFromPriorMath(t *testing.T) {
	cases := []struct {
		prior, margin float64
		want          domain.OddsValue // hundredths
	}{
		{0.20, 0.00, 500},    // (1/0.2)/1 = 5.00
		{0.20, 0.08, 463},    // 5 / 1.08 = 4.6296 -> 4.63
		{0.50, 0.10, 182},    // 2 / 1.10 = 1.8181 -> 1.82
		{0.99, 0.00, 101},    // 1.0101 -> 1.01 (floor not even needed)
		{0.999, 0.20, 101},   // ~0.834 -> floored to 1.01
		{0.0, 0.10, MaxOdds}, // never won -> ceiling
	}
	for _, tc := range cases {
		got := OddsFromPrior(tc.prior, tc.margin)
		if got != tc.want {
			t.Errorf("OddsFromPrior(%v,%v)=%d, want %d", tc.prior, tc.margin, got, tc.want)
		}
	}
}

func TestSumOfImpliedEqualsOnePlusMargin(t *testing.T) {
	cat := markets.DefaultCatalog()
	desc := sim.RaceDescriptor{
		TrackID:      "oval",
		TrackVersion: "v1",
		MarbleCount:  8,
		Forms:        []int{2, -1, 0, 1, -2, 0, 2, -1},
	}
	priors, err := ConditionedPriors(cat, desc, 4000, 123)
	if err != nil {
		t.Fatalf("ConditionedPriors: %v", err)
	}
	margins := DefaultMargins()
	board := MakeBoard(priors, margins)

	// For the WINNER market the implied probabilities (1/decimal-odds) should
	// sum to approximately 1 + margin. Rounding each of 8 prices to 2 decimals
	// introduces a small tolerance.
	var impliedSum float64
	for _, sel := range (markets.Winner{}).Selections(8) {
		o := board[sel]
		if o == 0 {
			t.Fatalf("missing odds for %s", sel)
		}
		impliedSum += 1.0 / o.Float()
	}
	wantSum := 1.0 + margins.For("WINNER")
	if math.Abs(impliedSum-wantSum) > 0.03 {
		t.Errorf("WINNER sum-of-implied=%.4f, want ~%.4f (margin %.2f)", impliedSum, wantSum, margins.For("WINNER"))
	}
}

func TestBoardCoversAllSelections(t *testing.T) {
	cat := markets.DefaultCatalog()
	desc := sim.RaceDescriptor{TrackID: "oval", TrackVersion: "v1", MarbleCount: 8, Forms: make([]int, 8)}
	priors, err := ConditionedPriors(cat, desc, 1000, 5)
	if err != nil {
		t.Fatalf("ConditionedPriors: %v", err)
	}
	board := MakeBoard(priors, DefaultMargins())
	for _, sel := range cat.AllSelections(8) {
		o, ok := board[sel]
		if !ok {
			t.Errorf("board missing %s", sel)
		}
		if o < domain.MinOdds {
			t.Errorf("%s odds %d below floor", sel, o)
		}
	}
}
