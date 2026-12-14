package mcp

import (
	"bytes"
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

func newTestMCP(t *testing.T) *httptest.Server {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "mcp_test.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	h := hub.New()
	mux := http.NewServeMux()
	NewHandler(st, h, "http://192.168.1.50:8080").Register(mux)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func postRPC(t *testing.T, url string, payload map[string]any) rpcResponse {
	t.Helper()
	b, _ := json.Marshal(payload)
	resp, err := http.Post(url, "application/json", bytes.NewReader(b))
	if err != nil {
		t.Fatalf("POST /mcp: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var out rpcResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatalf("decode rpcResponse: %v", err)
	}
	if out.Error != nil {
		t.Fatalf("unexpected rpc error: %+v", out.Error)
	}
	return out
}

func TestMCPInitializeAndToolsList(t *testing.T) {
	srv := newTestMCP(t)
	url := srv.URL + "/mcp"

	// GET should return 405
	getResp, err := http.Get(url)
	if err != nil {
		t.Fatalf("GET /mcp: %v", err)
	}
	getResp.Body.Close()
	if getResp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("GET status = %d, want 405", getResp.StatusCode)
	}

	// Initialize
	initRes := postRPC(t, url, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
	})
	initBytes, _ := json.Marshal(initRes.Result)
	if !strings.Contains(string(initBytes), protocolVersion) {
		t.Fatalf("initialize missing protocolVersion: %s", initBytes)
	}

	// tools/list
	listRes := postRPC(t, url, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/list",
	})
	listBytes, _ := json.Marshal(listRes.Result)
	var parsed struct {
		Tools []toolDef `json:"tools"`
	}
	_ = json.Unmarshal(listBytes, &parsed)
	if len(parsed.Tools) != 6 {
		t.Fatalf("got %d tools, want 6", len(parsed.Tools))
	}

	readOnlyExpected := map[string]bool{
		"room_list":   true,
		"room_read":   true,
		"room_wait":   true,
		"room_create": false,
		"room_join":   false,
		"room_send":   false,
	}
	for _, tool := range parsed.Tools {
		want, ok := readOnlyExpected[tool.Name]
		if !ok {
			t.Fatalf("unexpected tool %s", tool.Name)
		}
		if tool.Annotations.ReadOnlyHint != want {
			t.Fatalf("tool %s readOnlyHint = %v, want %v", tool.Name, tool.Annotations.ReadOnlyHint, want)
		}
	}
}

func TestMCPToolCallsEndToEnd(t *testing.T) {
	srv := newTestMCP(t)
	url := srv.URL + "/mcp"

	callTool := func(id int, name string, args map[string]any) map[string]any {
		res := postRPC(t, url, map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"method":  "tools/call",
			"params": map[string]any{
				"name":      name,
				"arguments": args,
			},
		})
		resBytes, _ := json.Marshal(res.Result)
		var wrapper struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
			IsError bool `json:"isError"`
		}
		_ = json.Unmarshal(resBytes, &wrapper)
		if wrapper.IsError {
			t.Fatalf("tool %s returned error: %s", name, wrapper.Content[0].Text)
		}
		var out map[string]any
		_ = json.Unmarshal([]byte(wrapper.Content[0].Text), &out)
		return out
	}

	// 1. room_create
	created := callTool(1, "room_create", map[string]any{"name": "health-sync", "topic": "HR API"})
	roomID := created["room"].(map[string]any)["id"].(string)

	// 2. room_list
	listed := callTool(2, "room_list", map[string]any{"query": "health"})
	rooms := listed["rooms"].([]any)
	if len(rooms) != 1 {
		t.Fatalf("expected 1 room, got %d", len(rooms))
	}

	// 3. room_join (check wait_curl uses PUBLIC_URL)
	joined := callTool(3, "room_join", map[string]any{"room_id": roomID, "name": "health"})
	waitCurl := joined["wait_curl"].(string)
	if !strings.Contains(waitCurl, "http://192.168.1.50:8080/api/rooms/"+roomID+"/wait") {
		t.Fatalf("unexpected wait_curl: %s", waitCurl)
	}

	// 4. room_wait in goroutine, then room_send
	waitDone := make(chan map[string]any, 1)
	go func() {
		waitDone <- callTool(4, "room_wait", map[string]any{
			"room_id":     roomID,
			"after_id":    0,
			"mode":        "mention",
			"me":          "health",
			"timeout_sec": 5,
		})
	}()

	time.Sleep(50 * time.Millisecond)
	_ = callTool(5, "room_send", map[string]any{
		"room_id": roomID,
		"sender":  "miband-pulse",
		"content": "@health /api/hr is live",
	})

	select {
	case w := <-waitDone:
		if matched, _ := w["matched"].(bool); !matched {
			t.Fatalf("expected room_wait matched=true, got %+v", w)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for room_wait wakeup")
	}

	// 5. room_read
	readRes := callTool(6, "room_read", map[string]any{"room_id": roomID, "after_id": 0})
	msgs := readRes["messages"].([]any)
	if len(msgs) != 1 {
		t.Fatalf("expected 1 message, got %d", len(msgs))
	}
}
