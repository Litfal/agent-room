package hub

import (
	"testing"
	"time"
)

func TestHubPublishSubscribeAndIsolation(t *testing.T) {
	h := New()

	ch1, unsub1 := h.Subscribe("room-1")
	defer unsub1()
	ch2, unsub2 := h.Subscribe("room-2")
	defer unsub2()

	h.Publish("room-1", Event{Type: "message", Data: "hello"})

	select {
	case ev := <-ch1:
		if ev.Type != "message" || ev.Data != "hello" {
			t.Fatalf("unexpected event: %+v", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for room-1 event")
	}

	select {
	case ev := <-ch2:
		t.Fatalf("room-2 should not receive room-1 event, got %+v", ev)
	case <-time.After(30 * time.Millisecond):
	}

	// Unsubscribe should be idempotent and clean up.
	unsub1()
	unsub1()
	h.Publish("room-1", Event{Type: "message", Data: "after-unsub"})

	select {
	case ev := <-ch1:
		t.Fatalf("should not receive after unsub, got %+v", ev)
	default:
	}
}

func TestHubNonBlockingSlowSubscriber(t *testing.T) {
	h := New()
	_, unsub := h.Subscribe("room-slow")
	defer unsub()

	done := make(chan struct{})
	go func() {
		for i := 0; i < 100; i++ {
			h.Publish("room-slow", Event{Type: "message", Data: i})
		}
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Publish blocked on slow subscriber")
	}
}
