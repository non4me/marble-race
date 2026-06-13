// Package api exposes the game over HTTP: a REST surface for snapshots, bets,
// wallets and history, plus a Server-Sent Events stream for live round updates.
// SSE (not WebSocket) is deliberate: every live message flows server->client,
// EventSource gives browsers automatic reconnection for free, and it adds no
// dependency. Bets travel over plain POST.
package api

import "sync"

// Hub fans a single stream of byte messages out to many SSE subscribers. A slow
// subscriber never blocks the broadcaster: if its buffer is full the message is
// dropped for that subscriber, so one stalled browser cannot stall the game.
type Hub struct {
	bufSize int
	mu      sync.Mutex
	clients map[chan []byte]struct{}
}

// NewHub creates a Hub buffering bufSize messages per subscriber.
func NewHub(bufSize int) *Hub {
	if bufSize < 1 {
		bufSize = 1
	}
	return &Hub{bufSize: bufSize, clients: make(map[chan []byte]struct{})}
}

// Subscribe registers a new subscriber and returns its message channel together
// with a cancel func that unregisters and closes it. Always call cancel.
func (h *Hub) Subscribe() (<-chan []byte, func()) {
	ch := make(chan []byte, h.bufSize)
	h.mu.Lock()
	h.clients[ch] = struct{}{}
	h.mu.Unlock()

	var once sync.Once
	cancel := func() {
		once.Do(func() {
			h.mu.Lock()
			delete(h.clients, ch)
			h.mu.Unlock()
			close(ch)
		})
	}
	return ch, cancel
}

// Broadcast delivers msg to every subscriber, dropping it for any whose buffer
// is full.
func (h *Hub) Broadcast(msg []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch := range h.clients {
		select {
		case ch <- msg:
		default:
		}
	}
}

// Count returns the current subscriber count.
func (h *Hub) Count() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.clients)
}
