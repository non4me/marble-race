package audit

import (
	"testing"
)

func TestChainAppendAndVerify(t *testing.T) {
	c := NewChain()
	if _, err := c.Append("RoundStateChanged", map[string]any{"state": "BETTING_OPEN"}); err != nil {
		t.Fatalf("append 1: %v", err)
	}
	if _, err := c.Append("OddsPublished", map[string]any{"market": "WINNER"}); err != nil {
		t.Fatalf("append 2: %v", err)
	}
	if _, err := c.Append("SeedRevealed", map[string]any{"seed": "abcd"}); err != nil {
		t.Fatalf("append 3: %v", err)
	}
	if err := c.Verify(); err != nil {
		t.Fatalf("Verify on intact chain: %v", err)
	}
	entries := c.Entries()
	if len(entries) != 3 {
		t.Fatalf("got %d entries, want 3", len(entries))
	}
	if entries[0].PrevHash != GenesisHash {
		t.Errorf("first entry prev_hash=%q, want genesis %q", entries[0].PrevHash, GenesisHash)
	}
	if entries[1].PrevHash != entries[0].ContentHash {
		t.Error("entry 2 prev_hash must equal entry 1 content_hash")
	}
	if entries[0].Seq != 0 || entries[2].Seq != 2 {
		t.Errorf("seqs wrong: %d, %d", entries[0].Seq, entries[2].Seq)
	}
}

func TestChainDetectsTamperedPayload(t *testing.T) {
	c := NewChain()
	c.Append("A", map[string]any{"v": 1})
	c.Append("B", map[string]any{"v": 2})
	c.Append("C", map[string]any{"v": 3})

	// Tamper with a payload in the middle of the chain.
	c.entries[1].Payload = []byte(`{"v":99}`)

	if err := c.Verify(); err == nil {
		t.Fatal("Verify must fail on tampered payload")
	}
}

func TestChainDetectsBrokenLink(t *testing.T) {
	c := NewChain()
	c.Append("A", nil)
	c.Append("B", nil)

	// Re-point prev_hash to break the link without touching content.
	c.entries[1].PrevHash = "deadbeef"

	if err := c.Verify(); err == nil {
		t.Fatal("Verify must fail on broken link")
	}
}

func TestChainEmptyVerifies(t *testing.T) {
	if err := NewChain().Verify(); err != nil {
		t.Fatalf("empty chain should verify: %v", err)
	}
}
