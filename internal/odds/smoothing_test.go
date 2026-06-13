package odds

import (
	"math"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/markets"
)

// TestSmoothPriorsBlendsTowardBaseRate exercises the conjugate-prior blend on a
// production-shape WINNER market (8 marbles, N=17 — the Castle config). The
// 0-count and full-count edge selections should land at the analytic min/max,
// which together cap published WINNER odds at ≈ 17.3x (the sanity ceiling
// Vlad's msg 1101 implied: "12% chance → no 50x").
func TestSmoothPriorsBlendsTowardBaseRate(t *testing.T) {
	cat := markets.NewCatalog(markets.Winner{})
	const n = 17
	const marbleCount = 8
	// Observed priors: marble_1 = 0/17, marble_2 = 17/17 (extreme spread).
	observed := map[domain.Selection]float64{
		{Market: "WINNER", Outcome: "marble_1"}: 0.0,
		{Market: "WINNER", Outcome: "marble_2"}: 1.0,
	}

	smoothed := SmoothPriors(observed, cat, marbleCount, n)

	// PriorWeight = N gives a 50/50 blend: smoothed = 0.5·base + 0.5·observed.
	// base = 1/8 = 0.125.
	wantMin := 0.5*0.125 + 0.5*0.0 // 0.0625
	wantMax := 0.5*0.125 + 0.5*1.0 // 0.5625
	got1 := smoothed[domain.Selection{Market: "WINNER", Outcome: "marble_1"}]
	got2 := smoothed[domain.Selection{Market: "WINNER", Outcome: "marble_2"}]
	if math.Abs(got1-wantMin) > 1e-9 {
		t.Errorf("smoothed[marble_1] = %.6f, want %.6f", got1, wantMin)
	}
	if math.Abs(got2-wantMax) > 1e-9 {
		t.Errorf("smoothed[marble_2] = %.6f, want %.6f", got2, wantMax)
	}

	// Resulting odds at the production WINNER margin (8%) must respect Vlad's
	// "no 50x for a 12% base" constraint — the long-shot ceiling at 14.8x and
	// the headline floor at ~1.65x.
	const winnerMargin = 0.08
	longShot := OddsFromPrior(got1, winnerMargin)
	headline := OddsFromPrior(got2, winnerMargin)
	if longShot >= 5000 { // 50.00 in OddsValue hundredths
		t.Errorf("smoothed long-shot odds = %d (>= 50.00), want < 50.00 per Vlad msg 1101", longShot)
	}
	if longShot >= MaxOdds {
		t.Errorf("smoothed long-shot still hits MaxOdds — smoothing failed")
	}
	if headline < 100 { // 1.00 floor
		t.Errorf("smoothed headline odds = %d, want >= 1.01 floor", headline)
	}
}

// TestSmoothPriorsPreservesShapeForLargeN verifies smoothing degrades to almost
// no-op when N is large enough that the MC estimate is itself tight. Setting
// N = 10000 and base = 1/8, observed = 0 should still pull the smoothed prior
// substantially toward 1/16 (because PriorWeight tracks N, the blend stays
// 50/50); we just verify it stays consistent with the documented formula.
func TestSmoothPriorsFormulaConsistency(t *testing.T) {
	cat := markets.NewCatalog(markets.Winner{})
	const marbleCount = 8
	for _, n := range []int{1, 17, 200, 10000} {
		observed := map[domain.Selection]float64{
			{Market: "WINNER", Outcome: "marble_1"}: 0.3, // arbitrary observed prior
		}
		smoothed := SmoothPriors(observed, cat, marbleCount, n)
		// (PriorWeight·base + N·observed) / (PriorWeight + N) with PriorWeight=N
		// collapses to (base + observed) / 2.
		want := (0.125 + 0.3) / 2.0
		got := smoothed[domain.Selection{Market: "WINNER", Outcome: "marble_1"}]
		if math.Abs(got-want) > 1e-9 {
			t.Errorf("n=%d: smoothed = %.6f, want %.6f", n, got, want)
		}
	}
}

// TestSmoothPriorsLeavesUnknownMarketsUnchanged is a defensive check: a prior
// map entry for a market the catalog doesn't know about should pass through
// (no panic, no zeroing). The orchestrator builds both from the same catalog,
// so this never happens in prod, but the test pins the contract.
func TestSmoothPriorsLeavesUnknownMarketsUnchanged(t *testing.T) {
	cat := markets.NewCatalog(markets.Winner{}) // catalog has only WINNER
	observed := map[domain.Selection]float64{
		{Market: "MYSTERY", Outcome: "x"}: 0.42,
	}
	smoothed := SmoothPriors(observed, cat, 8, 17)
	got := smoothed[domain.Selection{Market: "MYSTERY", Outcome: "x"}]
	if got != 0.42 {
		t.Errorf("unknown-market prior changed: %.4f, want 0.42 (passthrough)", got)
	}
}

// TestBaseRateContract pins the structural a-priori probabilities each market
// exposes. Smoothing depends on these being right — a regression here silently
// shifts every published odds value.
func TestBaseRateContract(t *testing.T) {
	cases := []struct {
		name string
		m    markets.Market
		n    int
		want float64
	}{
		{"WINNER n=8", markets.Winner{}, 8, 1.0 / 8.0},
		{"WINNER n=4", markets.Winner{}, 4, 0.25},
		{"TOP_3 n=8", markets.Top3{}, 8, 3.0 / 8.0},
		{"TOP_3 n=3 (clamped)", markets.Top3{}, 3, 1.0},
		{"WINNER_ODD_EVEN", markets.WinnerOddEven{}, 8, 0.5},
		{"CHECKPOINT_LEADER n=8", markets.CheckpointLeader{}, 8, 1.0 / 8.0},
		{"WINNER n=0 (safe)", markets.Winner{}, 0, 0.0},
	}
	for _, tc := range cases {
		got := tc.m.BaseRate(tc.n)
		if math.Abs(got-tc.want) > 1e-9 {
			t.Errorf("%s: BaseRate = %.6f, want %.6f", tc.name, got, tc.want)
		}
	}
}
