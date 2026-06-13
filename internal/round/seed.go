package round

import (
	"errors"
	"fmt"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/sim"
)

// ErrSeedSealed is returned when the plaintext server seed is requested before
// the round has reached a state in which revealing it is allowed.
var ErrSeedSealed = errors.New("server seed is sealed until SETTLED")

// SealedSeed wraps a server seed so the public reveal is gated by lifecycle
// state (RACE-5 / ROUND-10): the commit hash is published before BETTING_OPEN,
// but the plaintext is only handed out once the round is SETTLED (or later).
// The simulation engine, which legitimately needs the plaintext earlier, uses
// Seed() directly — the gate guards only the publicly served reveal.
type SealedSeed struct {
	seed domain.Seed
}

// NewSealedSeed generates a fresh random server seed (no drama filter).
// Used by tests and any caller that doesn't have a RaceDescriptor at hand.
func NewSealedSeed() (SealedSeed, error) {
	s, err := domain.NewSeed()
	if err != nil {
		return SealedSeed{}, err
	}
	return SealedSeed{seed: s}, nil
}

// NewSealedSeedFor generates a fresh seed whose simulated race meets the
// per-seed lead-change target (Vlad msg 1648/1650). The target is derived
// from the seed itself (1..5, deterministic) so anyone holding the revealed
// seed can independently verify both the target and the count.
//
// Provably-fair preserved: the committed seed is still the single source of
// truth for the outcome. The retry just filters candidate seeds whose natural
// physics happen to produce too few lead changes.
//
// Bounded retry: up to maxLeadChangeAttempts (200). On exhaustion, falls
// back to the last attempted seed so a round can still be created — the
// drama filter is best-effort, not a hard gate that could stall the game.
func NewSealedSeedFor(desc sim.RaceDescriptor) (SealedSeed, error) {
	const maxLeadChangeAttempts = 200
	var last SealedSeed
	for attempt := 0; attempt < maxLeadChangeAttempts; attempt++ {
		s, err := domain.NewSeed()
		if err != nil {
			return SealedSeed{}, err
		}
		last = SealedSeed{seed: s}
		out, err := sim.SimulateAny(desc, s)
		if err != nil {
			// SimulateAny failed (e.g. unknown track) — the round still has
			// to be created so its scheduler can void it later (BAD_DESC
			// path). Fall back to the plain random seed with no drama filter.
			return last, nil
		}
		target := sim.TargetLeadChanges(s)
		if sim.CountLeadChanges(out) >= target {
			return SealedSeed{seed: s}, nil
		}
	}
	if last.seed.ServerSeed == nil {
		return SealedSeed{}, errors.New("could not generate any seed")
	}
	return last, nil
}

// Commit returns the SHA-256 hex digest published before betting opens.
func (s SealedSeed) Commit() string { return s.seed.Commit() }

// Seed returns the underlying seed for the simulation engine (internal use).
func (s SealedSeed) Seed() domain.Seed { return s.seed }

// Reveal returns the plaintext server seed (hex) if the round state permits it,
// otherwise ErrSeedSealed. Revealing is permitted from SETTLED onward.
func (s SealedSeed) Reveal(state State) (string, error) {
	switch state {
	case StateSettled, StateArchived:
		return s.seed.Hex(), nil
	default:
		return "", fmt.Errorf("%w (state=%s)", ErrSeedSealed, state)
	}
}
