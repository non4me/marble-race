package markets

import (
	"fmt"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/sim"
)

// CheckpointLeader is an in-running market: it pays the marble ranked first at a
// specific track checkpoint (Index into Outcome.Checkpoints), settled in virtual
// time as the race passes that checkpoint rather than at the finish (MARKET-1,
// SETTLE-2). The demo offers it on the halfway checkpoint.
//
// HalfwayCheckpointIndex (the demo's choice) is declared in catalog.go.
type CheckpointLeader struct{ Index int }

// CheckpointLeaderCode is the stable market code for the in-running leader market.
const CheckpointLeaderCode = "CHECKPOINT_LEADER"

func (CheckpointLeader) Code() string { return CheckpointLeaderCode }
func (CheckpointLeader) Kind() Kind   { return InRunning }

func (CheckpointLeader) Selections(n int) []domain.Selection {
	return marbleSelections("CHECKPOINT_LEADER", n)
}

// BaseRate: equiprobable marbles → any one of n leads a given checkpoint with
// probability 1/n a priori (same structure as WINNER).
func (CheckpointLeader) BaseRate(n int) float64 {
	if n <= 0 {
		return 0
	}
	return 1.0 / float64(n)
}

func (m CheckpointLeader) Resolve(sel domain.Selection, out sim.Outcome) (Result, error) {
	id, err := parseMarble(sel.Outcome)
	if err != nil {
		return Loss, err
	}
	if m.Index < 0 || m.Index >= len(out.Checkpoints) {
		return Loss, fmt.Errorf("checkpoint index %d out of range (%d checkpoints)", m.Index, len(out.Checkpoints))
	}
	cp := out.Checkpoints[m.Index]
	if len(cp) == 0 {
		return Loss, fmt.Errorf("empty ranking at checkpoint %d", m.Index)
	}
	if cp[0] == id {
		return Win, nil
	}
	return Loss, nil
}

// KindOf reports the Kind of the market named by code, or false if not enabled.
func (c *Catalog) KindOf(code string) (Kind, bool) {
	m, ok := c.byCode[code]
	if !ok {
		return "", false
	}
	return m.Kind(), true
}
