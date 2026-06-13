package round

import (
	"fmt"

	"github.com/vt/marble-race-betting/internal/audit"
	"github.com/vt/marble-race-betting/internal/bus"
	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/sim"
)

// EvRoundStateChanged is published on every successful state transition.
const EvRoundStateChanged bus.EventKind = "RoundStateChanged"

// StateChange is the payload of an EvRoundStateChanged event.
type StateChange struct {
	RoundID domain.RoundID `json:"round_id"`
	From    State          `json:"from"`
	To      State          `json:"to"`
	Commit  string         `json:"commit,omitempty"` // seed commit, carried at BETTING_OPEN
	Seed    string         `json:"seed,omitempty"`   // revealed plaintext, carried at SETTLED
}

// Round is a single race round and its lifecycle. It owns its sealed seed,
// descriptor, simulated outcome, and a per-round audit chain.
type Round struct {
	ID         domain.RoundID
	State      State
	Descriptor sim.RaceDescriptor
	Commit     string
	Outcome    *sim.Outcome
	// Course is the round's seed-derived renderable geometry, computed once at
	// construction (the layout of a procedural track is a function of the hidden
	// seed). It carries geometry only — never the seed — and is nil when the
	// descriptor names no 3D course (e.g. the legacy 1D oval). The orchestrator
	// exposes it only from RACING onward, so it is no more revealing than the
	// Timeline, which is also withheld until then.
	Course *sim.CourseDesc

	seed  SealedSeed
	chain *audit.Chain
	bus   *bus.Bus
}

// happyNext maps each state to its non-VOID successor.
var happyNext = map[State]State{
	StateScheduled:     StateBettingOpen,
	StateBettingOpen:   StateBettingClosed,
	StateBettingClosed: StateRacing,
	StateRacing:        StateSettled,
	StateSettled:       StateArchived,
}

// NewRound creates a round in SCHEDULED, generating its sealed seed and
// publishing the commit into the audit chain (ROUND-1, ROUND-2). Use this
// when the caller does not need to pre-derive an id from the commit; tests
// pass their own ids here. Production code goes through NewRoundWithSeed so
// the round id can be derived from the commit (SP9 #97.1 / Vlad msg 1248).
func NewRound(id domain.RoundID, desc sim.RaceDescriptor, b *bus.Bus) (*Round, error) {
	seed, err := NewSealedSeedFor(desc)
	if err != nil {
		return nil, err
	}
	return NewRoundWithSeed(id, desc, seed, b)
}

// NewRoundWithSeed is NewRound with an externally-supplied SealedSeed. The
// orchestrator uses this so it can compute the seed's commit FIRST, derive a
// commit-prefix round id, and pass both into the same round — eliminating
// the reused sequential-id ghost-bet bug (SP9 #97.1, Vlad msg 1248).
func NewRoundWithSeed(id domain.RoundID, desc sim.RaceDescriptor, seed SealedSeed, b *bus.Bus) (*Round, error) {
	r := &Round{
		ID:         id,
		State:      StateScheduled,
		Descriptor: desc,
		Commit:     seed.Commit(),
		seed:       seed,
		chain:      audit.NewChain(),
		bus:        b,
	}
	// Derive the renderable course geometry now (the seed is sealed but available
	// internally). Nil for non-course tracks; the seed is not part of the result.
	if cd, ok := sim.DescribeCourseFor(desc, seed.Seed()); ok {
		r.Course = &cd
	}
	if _, err := r.chain.Append("RoundScheduled", map[string]any{
		"round_id": id, "commit": r.Commit, "descriptor": desc,
	}); err != nil {
		return nil, err
	}
	return r, nil
}

// Advance moves the round to its next happy-path state, running the side effect
// attached to that transition. It is idempotent at the terminal state (returns
// an error once ARCHIVED).
func (r *Round) Advance() error {
	next, ok := happyNext[r.State]
	if !ok {
		return fmt.Errorf("round %s: no next state from %s", r.ID, r.State)
	}
	return r.transition(next)
}

// Void aborts the round (e.g. simulation failure or operator action). Legal
// from any active pre-settlement state.
func (r *Round) Void(reason string) error {
	if err := r.State.CanTransition(StateVoid); err != nil {
		return err
	}
	if _, err := r.chain.Append("RoundVoided", map[string]any{"reason": reason}); err != nil {
		return err
	}
	return r.transition(StateVoid)
}

// transition validates and applies from->to, runs the entry side effect, writes
// the audit entry, and publishes the event.
func (r *Round) transition(to State) error {
	from := r.State
	if err := from.CanTransition(to); err != nil {
		return err
	}

	change := StateChange{RoundID: r.ID, From: from, To: to}

	switch to {
	case StateBettingClosed:
		// ROUND-6: run the deterministic simulation on betting close. SimulateAny
		// routes to the 3D course sim or the legacy 1D oval per the descriptor.
		out, err := sim.SimulateAny(r.Descriptor, r.seed.Seed())
		if err != nil {
			return fmt.Errorf("round %s simulate: %w", r.ID, err)
		}
		r.Outcome = &out
	case StateBettingOpen:
		change.Commit = r.Commit
	case StateSettled:
		// ROUND-10 / RACE-5: reveal the plaintext seed.
		revealed, err := r.seed.Reveal(StateSettled)
		if err != nil {
			return err
		}
		change.Seed = revealed
	}

	r.State = to
	if _, err := r.chain.Append("RoundStateChanged", change); err != nil {
		return err
	}
	if r.bus != nil {
		r.bus.Publish(bus.Event{Kind: EvRoundStateChanged, RoundID: r.ID, Payload: change})
	}
	return nil
}

// Chain exposes the round's audit chain for verification.
func (r *Round) Chain() *audit.Chain { return r.chain }

// Reveal returns the plaintext seed if the current state permits (SETTLED+).
func (r *Round) Reveal() (string, error) { return r.seed.Reveal(r.State) }
