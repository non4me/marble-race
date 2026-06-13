package sim

import (
	"github.com/vt/marble-race-betting/internal/domain"
	"golang.org/x/crypto/chacha20"
)

// RNG is the deterministic random source for a race. It is a ChaCha20 keystream
// keyed by Seed.RNGKey() = SHA-256(server_seed ‖ client_seed) with a fixed
// all-zero 12-byte nonce. An empty client_seed makes the key reduce to
// sha256(server_seed), so server-only rounds are bit-identical to before.
//
// Stream/skip rules (part of the determinism contract — changing any of these
// changes every outcome and requires a track_version bump):
//   - key   = sha256(server_seed ‖ client_seed)  (32 bytes; client_seed empty ⇒ sha256(server_seed))
//   - nonce = 0x000000000000000000000000 (12 bytes)
//   - the keystream is read strictly sequentially; each Float64() consumes
//     exactly 8 bytes interpreted as a big-endian uint64 divided by 2^64.
//
// Callers must draw values in a fixed order (per simulation step, per marble in
// ascending MarbleID order) so the consumption order is reproducible.
type RNG struct {
	cipher *chacha20.Cipher
	block  [64]byte // one ChaCha20 block of buffered keystream
	off    int      // bytes consumed from block; 64 means "refill needed"
}

// NewRNG builds a deterministic RNG from a seed. The key is Seed.RNGKey() —
// sha256(server_seed ‖ client_seed) — the single source of truth shared with
// the verifier; an empty client_seed reduces it to sha256(server_seed).
func NewRNG(seed domain.Seed) *RNG {
	key := seed.RNGKey()
	var nonce [12]byte
	c, err := chacha20.NewUnauthenticatedCipher(key[:], nonce[:])
	if err != nil {
		// key is always 32 bytes and nonce 12 bytes, so this cannot fail.
		panic(err)
	}
	// off == 64 forces a refill on the first draw.
	return &RNG{cipher: c, off: 64}
}

// Float64 returns the next pseudo-random float in [0, 1). The keystream is
// consumed strictly sequentially in 8-byte big-endian chunks; buffering a full
// 64-byte block changes nothing about which bytes a given draw sees.
func (r *RNG) Float64() float64 {
	if r.off == 64 {
		for i := range r.block {
			r.block[i] = 0
		}
		r.cipher.XORKeyStream(r.block[:], r.block[:])
		r.off = 0
	}
	var u uint64
	for _, b := range r.block[r.off : r.off+8] {
		u = u<<8 | uint64(b)
	}
	r.off += 8
	// Divide by 2^64. Use 1<<53 mantissa precision to stay in [0,1).
	return float64(u>>11) / float64(1<<53)
}
