package markets

import (
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/sim"
)

// fixedOutcome: marble 4 wins, 4,2,7 are top-3.
func fixedOutcome() sim.Outcome {
	return sim.Outcome{
		Finish: []domain.MarbleID{4, 2, 7, 1, 5, 3, 6, 8},
	}
}

func sel(market, outcome string) domain.Selection {
	return domain.Selection{Market: market, Outcome: outcome}
}

func TestWinnerResolve(t *testing.T) {
	out := fixedOutcome()
	cases := []struct {
		outcome string
		want    Result
	}{
		{"marble_4", Win},
		{"marble_2", Loss},
		{"marble_8", Loss},
	}
	for _, tc := range cases {
		got, err := (Winner{}).Resolve(sel("WINNER", tc.outcome), out)
		if err != nil {
			t.Fatalf("Resolve(%s): %v", tc.outcome, err)
		}
		if got != tc.want {
			t.Errorf("WINNER %s = %v, want %v", tc.outcome, got, tc.want)
		}
	}
}

func TestTop3Resolve(t *testing.T) {
	out := fixedOutcome()
	for _, tc := range []struct {
		outcome string
		want    Result
	}{
		{"marble_4", Win}, // 1st
		{"marble_2", Win}, // 2nd
		{"marble_7", Win}, // 3rd
		{"marble_1", Loss},
		{"marble_8", Loss},
	} {
		got, err := (Top3{}).Resolve(sel("TOP_3", tc.outcome), out)
		if err != nil {
			t.Fatalf("Resolve(%s): %v", tc.outcome, err)
		}
		if got != tc.want {
			t.Errorf("TOP_3 %s = %v, want %v", tc.outcome, got, tc.want)
		}
	}
}

func TestWinnerOddEvenResolve(t *testing.T) {
	out := fixedOutcome() // winner = 4 (even)
	if got, _ := (WinnerOddEven{}).Resolve(sel("WINNER_ODD_EVEN", "EVEN"), out); got != Win {
		t.Errorf("EVEN should win when winner is 4")
	}
	if got, _ := (WinnerOddEven{}).Resolve(sel("WINNER_ODD_EVEN", "ODD"), out); got != Loss {
		t.Errorf("ODD should lose when winner is 4")
	}
}

func TestCatalogSelectionsAndDispatch(t *testing.T) {
	c := DefaultCatalog()
	// 8 WINNER + 8 TOP_3 + 2 ODD_EVEN + 8 CHECKPOINT_LEADER = 26 selections.
	if got := len(c.AllSelections(8)); got != 26 {
		t.Fatalf("AllSelections(8)=%d, want 26", got)
	}
	res, err := c.Resolve(sel("WINNER", "marble_4"), fixedOutcome())
	if err != nil {
		t.Fatalf("dispatch: %v", err)
	}
	if res != Win {
		t.Errorf("dispatch WINNER:marble_4 = %v, want Win", res)
	}
	if _, err := c.Resolve(sel("NOPE", "x"), fixedOutcome()); err == nil {
		t.Error("unknown market should error")
	}
}

func TestParseMarbleErrors(t *testing.T) {
	for _, in := range []string{"", "marble_", "marble_x", "x_3", "3"} {
		if _, err := parseMarble(in); err == nil {
			t.Errorf("parseMarble(%q) expected error", in)
		}
	}
}
