package api

import (
	"testing"
	"time"
)

func TestHubBroadcastReachesSubscribers(t *testing.T) {
	h := NewHub(4)
	a, cancelA := h.Subscribe()
	b, cancelB := h.Subscribe()
	defer cancelA()
	defer cancelB()

	if h.Count() != 2 {
		t.Fatalf("count %d, want 2", h.Count())
	}
	h.Broadcast([]byte("hello"))

	for _, ch := range []<-chan []byte{a, b} {
		select {
		case msg := <-ch:
			if string(msg) != "hello" {
				t.Fatalf("got %q, want hello", msg)
			}
		case <-time.After(time.Second):
			t.Fatal("subscriber did not receive broadcast")
		}
	}
}

func TestHubCancelUnsubscribes(t *testing.T) {
	h := NewHub(4)
	_, cancel := h.Subscribe()
	if h.Count() != 1 {
		t.Fatalf("count %d, want 1", h.Count())
	}
	cancel()
	if h.Count() != 0 {
		t.Fatalf("count %d after cancel, want 0", h.Count())
	}
	cancel() // idempotent, must not panic
}

func TestHubDropsOnFullBuffer(t *testing.T) {
	h := NewHub(1)
	ch, cancel := h.Subscribe()
	defer cancel()

	// Two broadcasts with a buffer of 1: the first is buffered, the second is
	// dropped rather than blocking the broadcaster.
	h.Broadcast([]byte("first"))
	h.Broadcast([]byte("second")) // dropped

	if msg := <-ch; string(msg) != "first" {
		t.Fatalf("got %q, want first", msg)
	}
	select {
	case msg := <-ch:
		t.Fatalf("expected no second message, got %q", msg)
	case <-time.After(50 * time.Millisecond):
	}
}
