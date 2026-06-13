package domain

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
)

// Seed is the cryptographic input that, together with the Track and descriptor,
// fully determines a Race outcome. The server seed is committed before
// BETTING_OPEN and revealed at SETTLED (RACE-5). An optional ClientSeed carries
// player-contributed entropy that is mixed into the RNG key (NOT the commit);
// see RNGKey and docs/superpowers/plans/2026-05-29-client-seed.md.
type Seed struct {
	ServerSeed []byte
	// ClientSeed is optional, player-contributed entropy. Empty for server-only
	// rounds, in which case the RNG key derivation reduces bit-identically to
	// sha256(ServerSeed) — so existing rounds and goldens are unaffected.
	ClientSeed []byte
}

// NewSeed generates a random 32-byte server seed.
func NewSeed() (Seed, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return Seed{}, err
	}
	return Seed{ServerSeed: b}, nil
}

// SeedFromHex parses a hex-encoded server seed (used by the replay CLI and the
// in-browser verifier).
func SeedFromHex(s string) (Seed, error) {
	b, err := hex.DecodeString(s)
	if err != nil {
		return Seed{}, fmt.Errorf("invalid seed hex: %w", err)
	}
	if len(b) == 0 {
		return Seed{}, fmt.Errorf("empty seed")
	}
	return Seed{ServerSeed: b}, nil
}

// Hex returns the hex encoding of the server seed (the plaintext revealed at SETTLED).
func (s Seed) Hex() string { return hex.EncodeToString(s.ServerSeed) }

// Commit returns the SHA-256 hex digest published before BETTING_OPEN (RACE-5).
// It commits ONLY to the server seed — deliberately not to any client_seed — so
// the server fixes its seed before any client entropy exists and cannot grind
// server_seed against a known client_seed.
func (s Seed) Commit() string {
	h := sha256.Sum256(s.ServerSeed)
	return hex.EncodeToString(h[:])
}

// RNGKey is the 32-byte key the deterministic RNG is built from:
// sha256(server_seed ‖ client_seed). With an empty client_seed this equals
// sha256(server_seed), so server-only rounds (and all existing goldens) are
// unchanged. This is the single source of truth for the key derivation — both
// the server sim and the in-browser/WASM verifier must derive it identically.
func (s Seed) RNGKey() [32]byte {
	h := sha256.New()
	h.Write(s.ServerSeed)
	h.Write(s.ClientSeed) // empty/nil → no-op → reduces to sha256(ServerSeed)
	var out [32]byte
	copy(out[:], h.Sum(nil))
	return out
}
