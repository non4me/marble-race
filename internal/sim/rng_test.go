package sim

import (
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
)

func mustSeed(t *testing.T, hex string) domain.Seed {
	t.Helper()
	s, err := domain.SeedFromHex(hex)
	if err != nil {
		t.Fatalf("SeedFromHex(%q): %v", hex, err)
	}
	return s
}

func TestRNGDeterministic(t *testing.T) {
	seed := mustSeed(t, "00112233445566778899aabbccddeeff")
	a := NewRNG(seed)
	b := NewRNG(seed)
	for i := 0; i < 1000; i++ {
		x, y := a.Float64(), b.Float64()
		if x != y {
			t.Fatalf("draw %d differs: %v != %v", i, x, y)
		}
	}
}

func TestRNGRange(t *testing.T) {
	rng := NewRNG(mustSeed(t, "deadbeef"))
	for i := 0; i < 100000; i++ {
		v := rng.Float64()
		if v < 0 || v >= 1 {
			t.Fatalf("draw %d out of [0,1): %v", i, v)
		}
	}
}

func TestRNGDistinctSeeds(t *testing.T) {
	a := NewRNG(mustSeed(t, "aaaa"))
	b := NewRNG(mustSeed(t, "bbbb"))
	if a.Float64() == b.Float64() {
		t.Fatal("different seeds produced the same first draw")
	}
}

// TestRNGClientSeedBackwardCompat locks the backward-compatibility guarantee for
// the client_seed addition (item 4): a Seed with an empty ClientSeed (nil OR an
// empty slice) must produce the EXACT same keystream as today's server-only
// seed, so every existing round and golden outcome is unaffected. A non-empty
// ClientSeed must diverge.
func TestRNGClientSeedBackwardCompat(t *testing.T) {
	base := mustSeed(t, "0123456789abcdeffedcba98765432100123456789abcdeffedcba9876543210")

	withNil := domain.Seed{ServerSeed: base.ServerSeed, ClientSeed: nil}
	withEmpty := domain.Seed{ServerSeed: base.ServerSeed, ClientSeed: []byte{}}
	a, b, c := NewRNG(base), NewRNG(withNil), NewRNG(withEmpty)
	for i := 0; i < 1000; i++ {
		x := a.Float64()
		if y := b.Float64(); x != y {
			t.Fatalf("nil client_seed diverged at draw %d: %v != %v", i, x, y)
		}
		if z := c.Float64(); x != z {
			t.Fatalf("empty client_seed diverged at draw %d: %v != %v", i, x, z)
		}
	}

	withClient := domain.Seed{ServerSeed: base.ServerSeed, ClientSeed: []byte("player-entropy")}
	d, e := NewRNG(base), NewRNG(withClient)
	same := true
	for i := 0; i < 8; i++ {
		if d.Float64() != e.Float64() {
			same = false
			break
		}
	}
	if same {
		t.Fatal("non-empty client_seed produced an identical opening stream")
	}
}
