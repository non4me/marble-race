// Package markets defines the wager types offered on a race and the pure
// resolvers that map a Selection to WIN or LOSS given a race Outcome (MARKET-4).
// Per the demo scope it ships WINNER, TOP_3, and WINNER_ODD_EVEN; the Market
// interface makes adding the spec's other markets a localized change.
package markets

import (
	"fmt"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/sim"
)

// Kind distinguishes markets that resolve at the finish from ones that resolve
// mid-race at a checkpoint (MARKET-1).
type Kind string

const (
	PreRace   Kind = "PRE_RACE"
	InRunning Kind = "IN_RUNNING"
)

// Result is the resolution of a single selection against an outcome.
type Result int

const (
	Loss Result = iota
	Win
)

// Market is one wager type. Implementations are pure and stateless.
type Market interface {
	// Code is the stable market identifier used in a Selection (e.g. "WINNER").
	Code() string
	// Kind reports when the market resolves.
	Kind() Kind
	// Selections enumerates every selectable outcome for a race of marbleCount
	// marbles, in a stable order.
	Selections(marbleCount int) []domain.Selection
	// Resolve reports whether sel won given the race outcome.
	Resolve(sel domain.Selection, out sim.Outcome) (Result, error)
	// BaseRate returns the structural a-priori win probability of any single
	// selection in this market, before any form information. Marbles are
	// exchangeable before forms are revealed, so every selection in a given
	// market shares the same base rate (e.g. 1/n for WINNER, 3/n for TOP_3,
	// 1/2 for WINNER_ODD_EVEN). The odds engine blends the Monte-Carlo
	// estimate toward this rate (see odds.SmoothPriors) so a noisy small-N
	// sample never publishes odds farther from the base than the data warrant.
	BaseRate(marbleCount int) float64
}

// Catalog is an ordered registry of enabled markets, keyed by code.
type Catalog struct {
	order  []string
	byCode map[string]Market
}

// NewCatalog builds a catalog from the given markets, preserving order.
func NewCatalog(ms ...Market) *Catalog {
	c := &Catalog{byCode: make(map[string]Market, len(ms))}
	for _, m := range ms {
		c.order = append(c.order, m.Code())
		c.byCode[m.Code()] = m
	}
	return c
}

// HalfwayCheckpointIndex is the checkpoint the demo's in-running market settles
// on — CP2 at track fraction 0.50 (see sim.ovalV1.Checkpoints).
const HalfwayCheckpointIndex = 1

// DefaultCatalog is the demo's enabled market set.
func DefaultCatalog() *Catalog {
	return NewCatalog(Winner{}, Top3{}, WinnerOddEven{}, CheckpointLeader{Index: HalfwayCheckpointIndex})
}

// Get returns the market for a code, or false if not enabled.
func (c *Catalog) Get(code string) (Market, bool) {
	m, ok := c.byCode[code]
	return m, ok
}

// Markets returns the enabled markets in registration order.
func (c *Catalog) Markets() []Market {
	out := make([]Market, 0, len(c.order))
	for _, code := range c.order {
		out = append(out, c.byCode[code])
	}
	return out
}

// AllSelections returns every selection across every enabled market for a race
// of the given size — used by the odds engine to compute priors.
func (c *Catalog) AllSelections(marbleCount int) []domain.Selection {
	var out []domain.Selection
	for _, m := range c.Markets() {
		out = append(out, m.Selections(marbleCount)...)
	}
	return out
}

// Resolve dispatches to the market named by the selection.
func (c *Catalog) Resolve(sel domain.Selection, out sim.Outcome) (Result, error) {
	m, ok := c.Get(sel.Market)
	if !ok {
		return Loss, fmt.Errorf("unknown market %q", sel.Market)
	}
	return m.Resolve(sel, out)
}
