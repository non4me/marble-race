package odds

import (
	"math"
	"strconv"

	"github.com/vt/marble-race-betting/internal/domain"
)

// InRunningTemperature controls how sharply current track positions translate
// into "who is leading" probabilities. Smaller = sharper (the front-runner
// dominates); larger = flatter. Tuned for a visible-but-not-locked favourite.
const InRunningTemperature = 0.06

// LeaderProbabilities turns the marbles' current track fractions into the
// probability each one is ranked first at the upcoming checkpoint, via a softmax
// over position with temperature t. It is pure and order-preserving: a marble
// that is further along never gets a lower probability than one behind it, and
// the result always sums to 1. positions[i] is MarbleID i+1's fraction in [0,1].
func LeaderProbabilities(positions []float64, t float64) []float64 {
	n := len(positions)
	probs := make([]float64, n)
	if n == 0 {
		return probs
	}
	if t <= 0 {
		t = InRunningTemperature
	}
	// Subtract the max for numerical stability before exponentiating.
	max := positions[0]
	for _, p := range positions {
		if p > max {
			max = p
		}
	}
	var sum float64
	for i, p := range positions {
		probs[i] = math.Exp((p - max) / t)
		sum += probs[i]
	}
	for i := range probs {
		probs[i] /= sum
	}
	return probs
}

// InRunningBoard prices the CHECKPOINT_LEADER selections from the marbles'
// current positions: each marble's leader probability becomes a decimal price
// under the market margin. Returned keyed by selection so it can be merged into
// the live Board. marketCode is the in-running market's code.
func InRunningBoard(marketCode string, positions []float64, margin, t float64) Board {
	probs := LeaderProbabilities(positions, t)
	b := make(Board, len(probs))
	for i, p := range probs {
		sel := domain.Selection{Market: marketCode, Outcome: "marble_" + strconv.Itoa(i+1)}
		b[sel] = OddsFromPrior(p, margin)
	}
	return b
}
