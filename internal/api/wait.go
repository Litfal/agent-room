package api

import (
	"context"
	"errors"
	"fmt"
	"time"

	"agent-room/internal/hub"
	"agent-room/internal/store"
)

// WaitParams configures a blocking wait for room messages.
type WaitParams struct {
	RoomID  string
	AfterID int64
	Mode    string // "any" | "from" | "mention"
	From    string
	Me      string
	Timeout time.Duration
}

// WaitResult is returned by WaitForMessages and /api/rooms/{id}/wait.
type WaitResult struct {
	Matched  bool            `json:"matched"`
	Timeout  bool            `json:"timeout"`
	LastID   int64           `json:"last_id"`
	Messages []store.Message `json:"messages"`
}

// WaitForMessages implements race-free long-poll waiting:
// it subscribes to the in-memory hub BEFORE querying SQLite so no message
// published during the DB check can be missed.
func WaitForMessages(ctx context.Context, st *store.Store, h *hub.Hub, p WaitParams) (WaitResult, error) {
	mode := p.Mode
	if mode == "" {
		mode = "any"
	}
	switch mode {
	case "any", "from", "mention":
	default:
		return WaitResult{}, fmt.Errorf("invalid mode %q: must be any, from, or mention", mode)
	}
	if mode == "from" && p.From == "" {
		return WaitResult{}, errors.New("from is required when mode=from")
	}
	if mode == "mention" && p.Me == "" {
		return WaitResult{}, errors.New("me is required when mode=mention")
	}

	timeout := p.Timeout
	if timeout <= 0 {
		timeout = 300 * time.Second
	}
	if timeout > 1800*time.Second {
		timeout = 1800 * time.Second
	}

	// Subscribe BEFORE querying DB to avoid missing concurrent messages.
	ch, unsub := h.Subscribe(p.RoomID)
	defer unsub()

	existing, err := st.FindMatchingMessages(ctx, p.RoomID, p.AfterID, mode, p.From, p.Me)
	if err != nil {
		return WaitResult{}, err
	}
	if len(existing) > 0 {
		return WaitResult{
			Matched:  true,
			Timeout:  false,
			LastID:   existing[len(existing)-1].ID,
			Messages: existing,
		}, nil
	}

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	for {
		select {
		case <-ctx.Done():
			return WaitResult{
				Matched:  false,
				Timeout:  false,
				LastID:   p.AfterID,
				Messages: []store.Message{},
			}, ctx.Err()
		case <-timer.C:
			return WaitResult{
				Matched:  false,
				Timeout:  true,
				LastID:   p.AfterID,
				Messages: []store.Message{},
			}, nil
		case ev := <-ch:
			if ev.Type != "message" {
				continue
			}
			msg, ok := ev.Data.(store.Message)
			if !ok {
				continue
			}
			if msg.ID <= p.AfterID {
				continue
			}
			if !store.MatchMessage(msg, mode, p.From, p.Me) {
				continue
			}
			return WaitResult{
				Matched:  true,
				Timeout:  false,
				LastID:   msg.ID,
				Messages: []store.Message{msg},
			}, nil
		}
	}
}
