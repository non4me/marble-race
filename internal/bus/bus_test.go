package bus

import (
	"sync"
	"testing"
)

const (
	kindA EventKind = "A"
	kindB EventKind = "B"
)

func TestPublishFanOut(t *testing.T) {
	b := New(8)
	s1 := b.Subscribe(kindA)
	s2 := b.Subscribe(kindA)
	s3 := b.Subscribe(kindB)

	b.Publish(Event{Kind: kindA, Payload: 1})

	if got := (<-s1).Payload; got != 1 {
		t.Fatalf("s1 got %v, want 1", got)
	}
	if got := (<-s2).Payload; got != 1 {
		t.Fatalf("s2 got %v, want 1", got)
	}
	// s3 is subscribed to a different kind and must receive nothing.
	select {
	case e := <-s3:
		t.Fatalf("s3 unexpectedly received %v", e)
	default:
	}
}

func TestPublishDropsWhenFull(t *testing.T) {
	b := New(2) // buffer of 2
	_ = b.Subscribe(kindA)
	// Three publishes, nobody draining: first two buffer, third drops.
	b.Publish(Event{Kind: kindA})
	b.Publish(Event{Kind: kindA})
	b.Publish(Event{Kind: kindA})
	if got := b.Dropped(); got != 1 {
		t.Fatalf("Dropped()=%d, want 1", got)
	}
}

func TestConcurrentPublish(t *testing.T) {
	b := New(1000)
	s := b.Subscribe(kindA)
	var wg sync.WaitGroup
	const n = 100
	wg.Add(n)
	for i := 0; i < n; i++ {
		go func() {
			defer wg.Done()
			b.Publish(Event{Kind: kindA})
		}()
	}
	wg.Wait()
	count := 0
	for {
		select {
		case <-s:
			count++
			continue
		default:
		}
		break
	}
	if int64(count)+b.Dropped() != n {
		t.Fatalf("received %d + dropped %d != %d", count, b.Dropped(), n)
	}
}
