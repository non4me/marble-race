package domain

import (
	"crypto/sha256"
	"testing"
)

// TestSeedRNGKeyBackwardCompat: an empty ClientSeed (nil or empty slice) makes
// RNGKey reduce to sha256(ServerSeed), so server-only rounds — and every golden
// fixture — are bit-identical to before the client_seed addition (item 4). The
// commit is server-seed only and must never vary with client_seed (so the
// server cannot grind its seed against a known client_seed).
func TestSeedRNGKeyBackwardCompat(t *testing.T) {
	server := []byte{0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04}
	want := sha256.Sum256(server)

	for _, cs := range [][]byte{nil, {}} {
		s := Seed{ServerSeed: server, ClientSeed: cs}
		if got := s.RNGKey(); got != want {
			t.Fatalf("RNGKey with empty client_seed = %x, want sha256(server) = %x", got, want)
		}
	}

	c0 := Seed{ServerSeed: server}.Commit()
	c1 := Seed{ServerSeed: server, ClientSeed: []byte("anything")}.Commit()
	if c0 != c1 {
		t.Fatalf("commit changed with client_seed: %s != %s", c0, c1)
	}
}

// TestSeedRNGKeyClientSeedMixes: a non-empty client_seed changes the key, and
// the key equals a streaming sha256(server ‖ client).
func TestSeedRNGKeyClientSeedMixes(t *testing.T) {
	server := []byte("server-seed-bytes")
	client := []byte("client-seed-bytes")

	h := sha256.New()
	h.Write(server)
	h.Write(client)
	var want [32]byte
	copy(want[:], h.Sum(nil))

	if got := (Seed{ServerSeed: server, ClientSeed: client}).RNGKey(); got != want {
		t.Fatalf("RNGKey = %x, want sha256(server‖client) = %x", got, want)
	}
	if (Seed{ServerSeed: server}).RNGKey() == want {
		t.Fatal("client_seed did not change the RNG key")
	}
}
