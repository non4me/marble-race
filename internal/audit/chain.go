// Package audit provides a tamper-evident hash-chain of round events (AUDIT-1..5).
// Each entry links to the previous one by hash, so altering any historical
// payload invalidates every entry after it — making the round's history
// independently verifiable.
package audit

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sync"
	"time"
)

// GenesisHash is the prev_hash of the first entry in a chain.
const GenesisHash = "GENESIS"

// Entry is one immutable record in the chain. ContentHash is computed over the
// canonical encoding of {Seq, TS, Kind, Payload, PrevHash}; PrevHash links to
// the preceding entry's ContentHash.
type Entry struct {
	Seq         int64           `json:"seq"`
	TS          time.Time       `json:"ts"`
	Kind        string          `json:"kind"`
	Payload     json.RawMessage `json:"payload"`
	PrevHash    string          `json:"prev_hash"`
	ContentHash string          `json:"content_hash"`
}

// Chain is an append-only, hash-linked audit log. Safe for concurrent use.
type Chain struct {
	mu      sync.Mutex
	entries []Entry
	now     func() time.Time
}

// NewChain creates an empty chain using the wall clock.
func NewChain() *Chain {
	return &Chain{now: time.Now}
}

// hashInput is the canonical pre-image of an entry's ContentHash. Field order
// is fixed by the struct definition, and json.Marshal is deterministic for it.
type hashInput struct {
	Seq      int64           `json:"seq"`
	TSNanos  int64           `json:"ts_nanos"`
	Kind     string          `json:"kind"`
	Payload  json.RawMessage `json:"payload"`
	PrevHash string          `json:"prev_hash"`
}

// computeHash returns the content hash for an entry's fields.
func computeHash(seq int64, ts time.Time, kind string, payload json.RawMessage, prev string) (string, error) {
	b, err := json.Marshal(hashInput{
		Seq:      seq,
		TSNanos:  ts.UnixNano(),
		Kind:     kind,
		Payload:  payload,
		PrevHash: prev,
	})
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]), nil
}

// Append marshals payload, links it to the chain head, and stores the entry.
func (c *Chain) Append(kind string, payload any) (Entry, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return Entry{}, fmt.Errorf("marshal payload: %w", err)
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	seq := int64(len(c.entries))
	prev := GenesisHash
	if seq > 0 {
		prev = c.entries[seq-1].ContentHash
	}
	ts := c.now()
	hash, err := computeHash(seq, ts, kind, raw, prev)
	if err != nil {
		return Entry{}, err
	}
	e := Entry{Seq: seq, TS: ts, Kind: kind, Payload: raw, PrevHash: prev, ContentHash: hash}
	c.entries = append(c.entries, e)
	return e, nil
}

// Verify walks the chain, recomputing each content hash and checking each link.
// It returns an error identifying the first entry that fails.
func (c *Chain) Verify() error {
	c.mu.Lock()
	defer c.mu.Unlock()

	prev := GenesisHash
	for i, e := range c.entries {
		if e.PrevHash != prev {
			return fmt.Errorf("entry %d: broken link, prev_hash=%q want %q", i, e.PrevHash, prev)
		}
		want, err := computeHash(e.Seq, e.TS, e.Kind, e.Payload, e.PrevHash)
		if err != nil {
			return fmt.Errorf("entry %d: %w", i, err)
		}
		if want != e.ContentHash {
			return fmt.Errorf("entry %d: content hash mismatch (tampered payload?)", i)
		}
		prev = e.ContentHash
	}
	return nil
}

// Entries returns a copy of the chain for read-only inspection.
func (c *Chain) Entries() []Entry {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]Entry, len(c.entries))
	copy(out, c.entries)
	return out
}
