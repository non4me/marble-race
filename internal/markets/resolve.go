package markets

import (
	"fmt"
	"strconv"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/sim"
)

// marbleOutcome formats a marble id as a selection outcome string ("marble_3").
func marbleOutcome(id domain.MarbleID) string { return fmt.Sprintf("marble_%d", id) }

// parseMarble parses a "marble_3" outcome back to a MarbleID.
func parseMarble(outcome string) (domain.MarbleID, error) {
	const prefix = "marble_"
	if len(outcome) <= len(prefix) || outcome[:len(prefix)] != prefix {
		return 0, fmt.Errorf("invalid marble outcome %q", outcome)
	}
	n, err := strconv.Atoi(outcome[len(prefix):])
	if err != nil {
		return 0, fmt.Errorf("invalid marble outcome %q: %w", outcome, err)
	}
	return domain.MarbleID(n), nil
}

// marbleSelections returns one selection per marble for the given market code.
func marbleSelections(code string, marbleCount int) []domain.Selection {
	out := make([]domain.Selection, marbleCount)
	for i := 0; i < marbleCount; i++ {
		out[i] = domain.Selection{Market: code, Outcome: marbleOutcome(domain.MarbleID(i + 1))}
	}
	return out
}

// Winner: the marble first across the finish line.
type Winner struct{}

func (Winner) Code() string { return "WINNER" }
func (Winner) Kind() Kind   { return PreRace }
func (Winner) Selections(n int) []domain.Selection {
	return marbleSelections("WINNER", n)
}

// BaseRate: in n equiprobable marbles, the a-priori chance any specific marble
// wins is 1/n. For n=8 (the demo), base = 0.125.
func (Winner) BaseRate(n int) float64 {
	if n <= 0 {
		return 0
	}
	return 1.0 / float64(n)
}

func (Winner) Resolve(sel domain.Selection, out sim.Outcome) (Result, error) {
	id, err := parseMarble(sel.Outcome)
	if err != nil {
		return Loss, err
	}
	if len(out.Finish) == 0 {
		return Loss, fmt.Errorf("empty finish order")
	}
	if out.Finish[0] == id {
		return Win, nil
	}
	return Loss, nil
}

// Top3: the marble finishes in the first three positions.
type Top3 struct{}

func (Top3) Code() string { return "TOP_3" }
func (Top3) Kind() Kind   { return PreRace }
func (Top3) Selections(n int) []domain.Selection {
	return marbleSelections("TOP_3", n)
}

// BaseRate: a marble's a-priori chance of finishing top-3 in n equiprobable
// marbles is 3/n (the three top slots are equally likely to be any marble).
// For n=8, base = 0.375. Capped at 1.0 for n ≤ 3.
func (Top3) BaseRate(n int) float64 {
	if n <= 0 {
		return 0
	}
	if n <= 3 {
		return 1.0
	}
	return 3.0 / float64(n)
}

func (Top3) Resolve(sel domain.Selection, out sim.Outcome) (Result, error) {
	id, err := parseMarble(sel.Outcome)
	if err != nil {
		return Loss, err
	}
	limit := 3
	if len(out.Finish) < limit {
		limit = len(out.Finish)
	}
	for _, m := range out.Finish[:limit] {
		if m == id {
			return Win, nil
		}
	}
	return Loss, nil
}

// WinnerOddEven: parity of the winning marble's id.
type WinnerOddEven struct{}

func (WinnerOddEven) Code() string { return "WINNER_ODD_EVEN" }
func (WinnerOddEven) Kind() Kind   { return PreRace }
func (WinnerOddEven) Selections(int) []domain.Selection {
	return []domain.Selection{
		{Market: "WINNER_ODD_EVEN", Outcome: "ODD"},
		{Market: "WINNER_ODD_EVEN", Outcome: "EVEN"},
	}
}

// BaseRate: the winner's id parity is 50/50 a priori (half the marbles are
// odd-id, half even — exactly true for any even marble count).
func (WinnerOddEven) BaseRate(int) float64 { return 0.5 }

func (WinnerOddEven) Resolve(sel domain.Selection, out sim.Outcome) (Result, error) {
	if len(out.Finish) == 0 {
		return Loss, fmt.Errorf("empty finish order")
	}
	winnerOdd := out.Finish[0]%2 == 1
	switch sel.Outcome {
	case "ODD":
		if winnerOdd {
			return Win, nil
		}
		return Loss, nil
	case "EVEN":
		if !winnerOdd {
			return Win, nil
		}
		return Loss, nil
	default:
		return Loss, fmt.Errorf("invalid WINNER_ODD_EVEN outcome %q", sel.Outcome)
	}
}
