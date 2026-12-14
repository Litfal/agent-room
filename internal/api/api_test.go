package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agent-room/internal/hub"
	"agent-room/internal/store"
)

func newTestServer(t *testing.T) (*httptest.Server, *store.Store, *hub.Hub) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "api_test.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	h := hub.New()
	mux := http.NewServeMux()
	NewHandler(st, h).Register(mux)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv, st, h
}

func TestRoomAPIAndRangeRead(t *testing.T) {
	srv, _, _ := newTestServer(t)

	// Create room
	resp, err := http.Post(srv.URL+"/api/rooms", "application/json", strings.NewReader(`{"name":"sync","topic":"API sync"}`))
	if err != nil {
		t.Fatalf("POST /api/rooms: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status = %d, want 201", resp.StatusCode)
	}
	var createRes struct {
		Room store.Room `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&createRes)

	// Join without name -> random guest
	joinResp, err := http.Post(srv.URL+"/api/rooms/"+createRes.Room.ID+"/join", "application/json", strings.NewReader(`{"role":"human"}`))
	if err != nil {
		t.Fatalf("POST join: %v", err)
	}
	defer joinResp.Body.Close()
	var joinRes struct {
		Member          store.Member `json:"member"`
		LatestMessageID int64        `json:"latest_message_id"`
	}
	_ = json.NewDecoder(joinResp.Body).Decode(&joinRes)
	if !strings.HasPrefix(joinRes.Member.Name, "guest-") {
		t.Fatalf("expected random guest name, got %s", joinRes.Member.Name)
	}

	// Send two messages
	for _, msg := range []string{`{"sender":"health","content":"first"}`, `{"sender":"miband","content":"@health second"}`} {
		r, err := http.Post(srv.URL+"/api/rooms/"+createRes.Room.ID+"/messages", "application/json", strings.NewReader(msg))
		if err != nil {
			t.Fatalf("POST message: %v", err)
		}
		r.Body.Close()
	}

	// Range read after_id=1
	listResp, err := http.Get(srv.URL + "/api/rooms/" + createRes.Room.ID + "/messages?after_id=1&limit=10")
	if err != nil {
		t.Fatalf("GET messages: %v", err)
	}
	defer listResp.Body.Close()
	var listRes struct {
		Messages []store.Message `json:"messages"`
	}
	_ = json.NewDecoder(listResp.Body).Decode(&listRes)
	if len(listRes.Messages) != 1 || listRes.Messages[0].Sender != "miband" {
		t.Fatalf("unexpected range messages: %+v", listRes.Messages)
	}
}

func TestWaitImmediateAndBlockingWakeupAndTimeout(t *testing.T) {
	srv, st, h := newTestServer(t)
	ctx := context.Background()

	room, err := st.CreateRoom(ctx, "wait-room", "testing")
	if err != nil {
		t.Fatalf("CreateRoom: %v", err)
	}
	msg1, err := st.CreateMessage(ctx, room.ID, "miband", "@health already here")
	if err != nil {
		t.Fatalf("CreateMessage: %v", err)
	}

	// 1. Immediate return when matching message already exists after_id=0
	res, err := WaitForMessages(ctx, st, h, WaitParams{
		RoomID:  room.ID,
		AfterID: 0,
		Mode:    "mention",
		Me:      "health",
		Timeout: 2 * time.Second,
	})
	if err != nil || !res.Matched || res.Timeout || res.LastID != msg1.ID {
		t.Fatalf("expected immediate match, got %+v, err=%v", res, err)
	}

	// 2. Blocking wakeup over HTTP /wait, ignoring non-matching message first
	waitCh := make(chan WaitResult, 1)
	go func() {
		r, err := http.Get(srv.URL + "/api/rooms/" + room.ID + "/wait?after_id=1&mode=mention&me=health&timeout=5")
		if err != nil {
			return
		}
		defer r.Body.Close()
		var wr WaitResult
		_ = json.NewDecoder(r.Body).Decode(&wr)
		waitCh <- wr
	}()

	time.Sleep(50 * time.Millisecond)
	// Non-matching message (mentions devops, not health)
	b1, _ := json.Marshal(map[string]string{"sender": "miband", "content": "@devops ignore me"})
	r1, err := http.Post(srv.URL+"/api/rooms/"+room.ID+"/messages", "application/json", bytes.NewReader(b1))
	if err == nil {
		r1.Body.Close()
	}

	select {
	case wr := <-waitCh:
		t.Fatalf("should not wake on non-matching mention: %+v", wr)
	case <-time.After(60 * time.Millisecond):
	}

	// Matching message (@health)
	b2, _ := json.Marshal(map[string]string{"sender": "miband", "content": "@health wake up"})
	r2, err := http.Post(srv.URL+"/api/rooms/"+room.ID+"/messages", "application/json", bytes.NewReader(b2))
	if err != nil {
		t.Fatalf("POST matching msg: %v", err)
	}
	r2.Body.Close()

	select {
	case wr := <-waitCh:
		if !wr.Matched || len(wr.Messages) != 1 || wr.Messages[0].Content != "@health wake up" {
			t.Fatalf("unexpected wakeup result: %+v", wr)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for wakeup")
	}

	// 3. Timeout case
	resTimeout, err := WaitForMessages(ctx, st, h, WaitParams{
		RoomID:  room.ID,
		AfterID: 100,
		Mode:    "any",
		Timeout: 80 * time.Millisecond,
	})
	if err != nil || resTimeout.Matched || !resTimeout.Timeout {
		t.Fatalf("expected timeout result, got %+v, err=%v", resTimeout, err)
	}
}
