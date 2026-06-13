package odds

import (
	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/markets"
)

// PriorWeight is the virtual-sample weight given to each market's structural
// base rate when blending with the Monte-Carlo estimate. It governs how
// aggressively SmoothPriors pulls noisy small-N priors back toward the base
// rate, expressed as "if we'd observed PriorWeight extra samples, distributed
// according to the base rate, how would that change our estimate?"
//
// Why blend at all: the production sample size is small (MARBLE_ODDS_N=17 on
// Castle, a CPU-burst budget choice). For 8 marbles in WINNER the per-marble
// win count is Poisson(N/K) = Poisson(2.1), so any given round has ~1 marble
// with 0 sample wins. Pricing that marble at 1/0 → MaxOdds publishes a
// "looks-broken" long shot — but the actual a-priori chance is 1/8 = 12.5%,
// so no sensible bookmaker would price it past ~10x. The fix is Bayesian
// shrinkage toward the structural rate (Vlad msg 1101: "ставка не может быть
// с рейтом большим 99 и даже 50 если шанс 12").
//
// Why PriorWeight = N (matching the OddsN config at smoothing time, not a
// fixed constant): the blend weight is `w = PriorWeight / (PriorWeight + N)`.
// Setting `PriorWeight = N` gives `w = 0.5` — a 50/50 mix of base rate and
// observed frequency — which guarantees the minimum smoothed prior for any
// market is `(1/K) / 2 = base/2`, capping odds at `2K · (1 + margin)`. For
// the demo (K=8 in WINNER, 8% margin): max smoothed odds ≈ 17.3x. That sits
// comfortably under Vlad's "12% → max ~50" sanity ceiling while still letting
// strong forms move the headline marble toward ~1.5x (count = N gives
// smoothed = 0.5·(1/K) + 0.5·1 = 0.5625 → odds ≈ 1.65x). Higher PriorWeight
// would compress this useful spread; lower would let noise leak back through.
// Tying the weight to N (instead of a constant) means a future capacity bump
// (e.g. N=200 if the CPU budget grows) automatically reduces smoothing — at
// N=200 the same `PriorWeight = N` still gives 50/50, BUT at that scale the
// MC estimate is much tighter (Poisson(25) per marble), so the blend doesn't
// hide a meaningful signal. If we ever want a fixed-strength prior instead,
// replace this with a constant; the math holds.
//
// SmoothPriors below callers pass the per-call N; this lets test setups pick
// their own sample size without bypassing the smoothing path.

// SmoothPriors blends observed Monte-Carlo priors toward each selection's
// market base rate using a Beta-Binomial conjugate update. The smoothed prior
// is:
//
//	smoothed = (PriorWeight · base + N · observed) / (PriorWeight + N)
//
// which is equivalent to a Beta(α, β) prior with mean = base and total
// "virtual sample" weight = PriorWeight, updated by the observed N samples.
//
// Markets whose Code is not in the catalog are returned unchanged (defensive
// — shouldn't happen since the priors map and the catalog originate together).
func SmoothPriors(observed map[domain.Selection]float64, cat *markets.Catalog, marbleCount, n int) map[domain.Selection]float64 {
	if n <= 0 || len(observed) == 0 {
		return observed
	}
	priorWeight := float64(n)
	out := make(map[domain.Selection]float64, len(observed))
	denom := priorWeight + float64(n)
	for sel, p := range observed {
		m, ok := cat.Get(sel.Market)
		if !ok {
			out[sel] = p
			continue
		}
		base := m.BaseRate(marbleCount)
		// (PriorWeight · base + N · observed) / (PriorWeight + N)
		out[sel] = (priorWeight*base + float64(n)*p) / denom
	}
	return out
}
