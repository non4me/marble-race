package odds

import (
	"math/rand/v2"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/markets"
	"github.com/vt/marble-race-betting/internal/sim"
)

// MaxOdds caps the published price so a selection that never won in the sample
// (prior 0) still gets a finite, bettable number rather than infinity. The cap
// was 100000 (1000.00) but the production sample size (MARBLE_ODDS_N=17 on
// Castle, tuned to the box's burst-CPU budget) is small enough that any marble
// with 0 sample wins in a given round hits the ceiling — making ~1 chip per
// market display the cap. The old 1000.00 cap (a) read as "broken/silly" rather
// than a long shot price, and (b) overflowed the bet-chip layout. 9999 (99.99)
// is the largest cap that fits a 4-char chip slot ("99.99") cleanly and still
// reads as a realistic long-shot bookmaker price (per Vlad msg 1098).
const MaxOdds domain.OddsValue = 9999 // 99.99

// Margins maps a market code to its operator margin (ODDS-1), the amount by
// which sum-of-implied-probabilities exceeds 1.0.
type Margins map[string]float64

// DefaultMargins are the demo's per-market margins.
func DefaultMargins() Margins {
	return Margins{
		"WINNER":            0.08,
		"TOP_3":             0.10,
		"WINNER_ODD_EVEN":   0.05,
		"CHECKPOINT_LEADER": 0.10,
	}
}

// For returns the margin for a market code, defaulting to 10%.
func (m Margins) For(code string) float64 {
	if v, ok := m[code]; ok {
		return v
	}
	return 0.10
}

// FixedForms returns a FormsFn that always yields f — the per-race conditioning
// case where Forms are realized and only the server seed varies (ODDS-3).
func FixedForms(f []int) FormsFn {
	return func(*rand.Rand) []int { return f }
}

// ConditionedPriors estimates per-race priors by Monte-Carlo with the realized
// Forms held fixed (ODDS-3). samplerSeed keeps the estimate reproducible and is
// independent of the round's secret server seed.
func ConditionedPriors(cat *markets.Catalog, desc sim.RaceDescriptor, n int, samplerSeed uint64) (map[domain.Selection]float64, error) {
	return Estimate(cat, desc.TrackID, desc.TrackVersion, desc.MarbleCount, n, FixedForms(desc.Forms), samplerSeed)
}

// OddsFromPrior applies ODDS-4: decimal = (1/prior)/(1+margin), rounded to two
// decimals with a 1.01 floor (handled by domain.NewOdds) and a MaxOdds ceiling.
func OddsFromPrior(prior, margin float64) domain.OddsValue {
	if prior <= 0 {
		return MaxOdds
	}
	decimal := (1.0 / prior) / (1.0 + margin)
	o := domain.NewOdds(decimal)
	if o > MaxOdds {
		return MaxOdds
	}
	return o
}

// Board is the published price for every selection of a round.
type Board map[domain.Selection]domain.OddsValue

// MakeBoard turns conditioned priors into a price board using per-market margins.
func MakeBoard(priors map[domain.Selection]float64, margins Margins) Board {
	b := make(Board, len(priors))
	for sel, p := range priors {
		b[sel] = OddsFromPrior(p, margins.For(sel.Market))
	}
	return b
}
