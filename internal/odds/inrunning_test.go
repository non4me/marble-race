package odds

import (
	"math"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
)

func TestLeaderProbabilitiesSumToOneAndOrder(t *testing.T) {
	probs := LeaderProbabilities([]float64{0.20, 0.50, 0.35}, InRunningTemperature)

	var sum float64
	for _, p := range probs {
		sum += p
	}
	if math.Abs(sum-1.0) > 1e-9 {
		t.Fatalf("probabilities sum to %v, want 1.0", sum)
	}
	// The marble furthest along (index 1) must be the most likely leader.
	if probs[1] <= probs[0] || probs[1] <= probs[2] {
		t.Fatalf("front-runner not favourite: %v", probs)
	}
	// And the trailing marble (index 0) the least likely.
	if probs[0] >= probs[2] {
		t.Fatalf("monotonicity broken: %v", probs)
	}
}

func TestLeaderProbabilitiesEqualPositionsEqualProb(t *testing.T) {
	probs := LeaderProbabilities([]float64{0.4, 0.4, 0.4, 0.4}, InRunningTemperature)
	for _, p := range probs {
		if math.Abs(p-0.25) > 1e-9 {
			t.Fatalf("equal positions should give equal probs, got %v", probs)
		}
	}
}

func TestInRunningBoardLowerOddsForLeader(t *testing.T) {
	// marble 2 (index 1) is furthest, so it must carry the lowest decimal odds.
	b := InRunningBoard("CHECKPOINT_LEADER", []float64{0.20, 0.55, 0.30}, DefaultMargins().For("CHECKPOINT_LEADER"), InRunningTemperature)

	leader := b[domain.Selection{Market: "CHECKPOINT_LEADER", Outcome: "marble_2"}]
	trailer := b[domain.Selection{Market: "CHECKPOINT_LEADER", Outcome: "marble_1"}]
	if leader == 0 || trailer == 0 {
		t.Fatalf("missing prices: leader=%v trailer=%v", leader, trailer)
	}
	if leader >= trailer {
		t.Fatalf("leader odds %v should be shorter than trailer odds %v", leader, trailer)
	}
	if leader < domain.OddsValue(101) {
		t.Fatalf("odds below the 1.01 floor: %v", leader)
	}
}
