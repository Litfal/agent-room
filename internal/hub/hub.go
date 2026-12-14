package hub

import "sync"

// Event represents a real-time room event broadcast to SSE and long-poll subscribers.
type Event struct {
	Type string `json:"type"`
	Data any    `json:"data"`
}

// Hub is an in-memory per-room pub/sub broker.
type Hub struct {
	mu   sync.RWMutex
	subs map[string]map[chan Event]struct{}
}

// New creates a new Hub.
func New() *Hub {
	return &Hub{
		subs: make(map[string]map[chan Event]struct{}),
	}
}

// Subscribe registers a listener for roomID and returns an event channel and an idempotent unsubscribe func.
func (h *Hub) Subscribe(roomID string) (<-chan Event, func()) {
	ch := make(chan Event, 32)
	h.mu.Lock()
	if h.subs[roomID] == nil {
		h.subs[roomID] = make(map[chan Event]struct{})
	}
	h.subs[roomID][ch] = struct{}{}
	h.mu.Unlock()

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			h.mu.Lock()
			if roomSubs, ok := h.subs[roomID]; ok {
				delete(roomSubs, ch)
				if len(roomSubs) == 0 {
					delete(h.subs, roomID)
				}
			}
			h.mu.Unlock()
		})
	}
	return ch, unsub
}

// Publish sends an event to all current subscribers of roomID without blocking.
func (h *Hub) Publish(roomID string, ev Event) {
	h.mu.RLock()
	roomSubs := h.subs[roomID]
	targets := make([]chan Event, 0, len(roomSubs))
	for ch := range roomSubs {
		targets = append(targets, ch)
	}
	h.mu.RUnlock()

	for _, ch := range targets {
		select {
		case ch <- ev:
		default:
			// Drop event for slow subscriber to avoid blocking publishers.
		}
	}
}
