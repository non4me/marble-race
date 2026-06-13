package round

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"testing"
)

func TestSealedSeedCommitMatchesReveal(t *testing.T) {
	s, err := NewSealedSeed()
	if err != nil {
		t.Fatalf("NewSealedSeed: %v", err)
	}
	revealed, err := s.Reveal(StateSettled)
	if err != nil {
		t.Fatalf("Reveal at SETTLED: %v", err)
	}
	raw, err := hex.DecodeString(revealed)
	if err != nil {
		t.Fatalf("revealed seed not hex: %v", err)
	}
	sum := sha256.Sum256(raw)
	if hex.EncodeToString(sum[:]) != s.Commit() {
		t.Fatal("commit does not equal sha256 of revealed seed")
	}
}

func TestSealedSeedRevealBlockedPreSettlement(t *testing.T) {
	s, err := NewSealedSeed()
	if err != nil {
		t.Fatalf("NewSealedSeed: %v", err)
	}
	for _, st := range []State{StateScheduled, StateBettingOpen, StateBettingClosed, StateRacing} {
		if _, err := s.Reveal(st); !errors.Is(err, ErrSeedSealed) {
			t.Errorf("Reveal at %s: want ErrSeedSealed, got %v", st, err)
		}
	}
	// Allowed at SETTLED and ARCHIVED.
	for _, st := range []State{StateSettled, StateArchived} {
		if _, err := s.Reveal(st); err != nil {
			t.Errorf("Reveal at %s: unexpected error %v", st, err)
		}
	}
}

func TestSealedSeedDrivesSimulation(t *testing.T) {
	// The sealed seed must be usable for simulation even while still sealed —
	// the engine has the plaintext; only the public reveal is gated.
	s, err := NewSealedSeed()
	if err != nil {
		t.Fatalf("NewSealedSeed: %v", err)
	}
	if len(s.Seed().ServerSeed) != 32 {
		t.Fatalf("expected 32-byte seed, got %d", len(s.Seed().ServerSeed))
	}
}
