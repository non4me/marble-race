// Package bus is the in-process, typed pub/sub used to decouple bounded
// contexts (round lifecycle, markets, settlement, real-time fan-out) without a
// message broker. It is deliberately a single-process bus: the demo is a
// modular monolith, so events never leave the process.
package bus

import (
	"sync"
	"sync/atomic"

	"github.com/vt/marble-race-betting/internal/domain"
)

// EventKind names a category of event. Concrete kinds live in the packages that
// emit them (e.g. round.RoundStateChanged).
type EventKind string

// Event is a single published message. Payload is the kind-specific body;
// consumers type-assert it based on Kind.
type Event struct {
	Kind    EventKind
	RoundID domain.RoundID
	Payload any
}

// Bus is a buffered, non-blocking fan-out. A slow subscriber never blocks a
// publisher: if its buffer is full the event is dropped and counted, so a
// stalled WebSocket client can never stall round progression.
type Bus struct {
	bufSize int
	mu      sync.RWMutex
	subs    map[EventKind][]chan Event
	dropped atomic.Int64
}

// New creates a Bus whose per-subscriber channels buffer bufSize events.
func New(bufSize int) *Bus {
	return &Bus{bufSize: bufSize, subs: make(map[EventKind][]chan Event)}
}

// Subscribe returns a receive-only channel delivering future events of kind.
func (b *Bus) Subscribe(kind EventKind) <-chan Event {
	ch := make(chan Event, b.bufSize)
	b.mu.Lock()
	b.subs[kind] = append(b.subs[kind], ch)
	b.mu.Unlock()
	return ch
}

// Publish delivers e to every subscriber of e.Kind. Delivery is non-blocking:
// a full subscriber buffer causes the event to be dropped (and counted) for
// that subscriber rather than blocking the publisher.
func (b *Bus) Publish(e Event) {
	b.mu.RLock()
	chans := b.subs[e.Kind]
	b.mu.RUnlock()
	for _, ch := range chans {
		select {
		case ch <- e:
		default:
			b.dropped.Add(1)
		}
	}
}

// Dropped reports how many deliveries were dropped due to full buffers. A
// non-zero value in production means a subscriber is too slow.
func (b *Bus) Dropped() int64 { return b.dropped.Load() }
