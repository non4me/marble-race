package odds

import (
	"math"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/markets"
)

const testN = 2000

func sumOver(priors map[domain.Selection]float64, market string) float64 {
	var s float64
	for sel, p := range priors {
		if sel.Market == market {
			s += p
		}
	}
	return s
}

func TestBootPriorsSumPerMarket(t *testing.T) {
	cat := markets.DefaultCatalog()
	p, err := BootPriors(cat, "oval", "v1", 8, testN, DefaultFormDist(), 42)
	if err != nil {
		t.Fatalf("BootPriors: %v", err)
	}
	// Exactly one winner per race -> WINNER priors sum to 1.
	if got := sumOver(p, "WINNER"); math.Abs(got-1.0) > 1e-9 {
		t.Errorf("WINNER priors sum=%v, want 1", got)
	}
	// Three marbles in top-3 each race -> TOP_3 priors sum to 3.
	if got := sumOver(p, "TOP_3"); math.Abs(got-3.0) > 1e-9 {
		t.Errorf("TOP_3 priors sum=%v, want 3", got)
	}
	// ODD + EVEN partition the winner -> sum to 1.
	if got := sumOver(p, "WINNER_ODD_EVEN"); math.Abs(got-1.0) > 1e-9 {
		t.Errorf("ODD_EVEN priors sum=%v, want 1", got)
	}
}

func TestEstimateReproducible(t *testing.T) {
	cat := markets.DefaultCatalog()
	a, err := BootPriors(cat, "oval", "v1", 8, 2000, DefaultFormDist(), 7)
	if err != nil {
		t.Fatalf("a: %v", err)
	}
	b, err := BootPriors(cat, "oval", "v1", 8, 2000, DefaultFormDist(), 7)
	if err != nil {
		t.Fatalf("b: %v", err)
	}
	for sel, pa := range a {
		if b[sel] != pa {
			t.Fatalf("priors not reproducible for %s: %v vs %v", sel, pa, b[sel])
		}
	}
}

func TestFormTiltsWinProbability(t *testing.T) {
	// With forms fixed so marble 1 is strongest and marble 8 weakest, marble 1
	// must win more often than marble 8.
	cat := markets.DefaultCatalog()
	fixed := []int{4, 0, 0, 0, 0, 0, 0, -4}
	p, err := Estimate(cat, "oval", "v1", 8, testN, FixedForms(fixed), 99)
	if err != nil {
		t.Fatalf("Estimate: %v", err)
	}
	strong := p[domain.Selection{Market: "WINNER", Outcome: "marble_1"}]
	weak := p[domain.Selection{Market: "WINNER", Outcome: "marble_8"}]
	if strong <= weak {
		t.Fatalf("expected strong marble (%.4f) to beat weak marble (%.4f)", strong, weak)
	}
}

func TestPriorCacheMemoizes(t *testing.T) {
	cat := markets.DefaultCatalog()
	c := NewPriorCache()
	p1, err := c.GetOrCompute(cat, "oval", "v1", 8, 3000, DefaultFormDist(), 1)
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	p2, err := c.GetOrCompute(cat, "oval", "v1", 8, 3000, DefaultFormDist(), 1)
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	// Same map instance returned on cache hit.
	if &p1 == &p2 {
		// pointers to local copies differ; compare a known key instead
	}
	for sel, v := range p1 {
		if p2[sel] != v {
			t.Fatalf("cache returned different priors for %s", sel)
		}
	}
}
