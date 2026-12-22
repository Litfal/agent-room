package mcp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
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
	if !strings.Contains(string(initBytes), "[DONE]") || !strings.Contains(string(initBytes), "[LEAVE]") {
		t.Fatalf("initialize instructions missing [DONE]/[LEAVE]: %s", initBytes)
	}
	if !strings.Contains(string(initBytes), "wait_loop_sh") || !strings.Contains(string(initBytes), "wait_loop_ps1") {
		t.Fatalf("initialize instructions missing loop commands: %s", initBytes)
	}
	if !strings.Contains(string(initBytes), "handoff snippet") {
		t.Fatalf("initialize instructions missing handoff guidance: %s", initBytes)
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

	// 3. room_join (check wait_curl, wait_loop_sh, wait_loop_ps1 use PUBLIC_URL)
	joined := callTool(3, "room_join", map[string]any{"room_id": roomID, "name": "health"})
	wantPrefix := "http://192.168.1.50:8080/api/rooms/" + roomID + "/wait"
	waitCurl := joined["wait_curl"].(string)
	if !strings.Contains(waitCurl, wantPrefix) || !strings.Contains(waitCurl, "timeout=1800") {
		t.Fatalf("unexpected wait_curl: %s", waitCurl)
	}
	waitLoopSH := joined["wait_loop_sh"].(string)
	if !strings.Contains(waitLoopSH, wantPrefix) || !strings.Contains(waitLoopSH, "timeout=600") {
		t.Fatalf("unexpected wait_loop_sh: %s", waitLoopSH)
	}
	waitLoopPS1 := joined["wait_loop_ps1"].(string)
	if !strings.Contains(waitLoopPS1, wantPrefix) || !strings.Contains(waitLoopPS1, "timeout=600") {
		t.Fatalf("unexpected wait_loop_ps1: %s", waitLoopPS1)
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

	// 6. room_join with duplicate name (case-insensitive) returns conflict hint & suggested_name
	if _, exists := joined["name_already_exists"]; exists {
		t.Fatalf("first room_join should not report name_already_exists: %+v", joined)
	}
	dupJoin := callTool(7, "room_join", map[string]any{"room_id": roomID, "name": "Health"})
	if dup, _ := dupJoin["name_already_exists"].(bool); !dup {
		t.Fatalf("expected name_already_exists=true, got %+v", dupJoin)
	}
	suggested, _ := dupJoin["suggested_name"].(string)
	if !strings.HasPrefix(suggested, "Health-") || strings.EqualFold(suggested, "health") {
		t.Fatalf("unexpected suggested_name: %q", suggested)
	}
	if _, ok := dupJoin["warning"].(string); !ok {
		t.Fatalf("expected warning on duplicate room_join, got %+v", dupJoin)
	}

	// 7. room_send warns when no @mention in multi-member room, unless [DONE]/[LEAVE]
	noMention := callTool(8, "room_send", map[string]any{
		"room_id": roomID,
		"sender":  "miband-pulse",
		"content": "forgot to mention you",
	})
	if _, ok := noMention["warning"].(string); !ok {
		t.Fatalf("expected warning when sending without @mention, got %+v", noMention)
	}

	withMention := callTool(9, "room_send", map[string]any{
		"room_id": roomID,
		"sender":  "miband-pulse",
		"content": "@health please check",
	})
	if _, ok := withMention["warning"]; ok {
		t.Fatalf("did not expect warning when @mention is present, got %+v", withMention)
	}

	withDone := callTool(10, "room_send", map[string]any{
		"room_id": roomID,
		"sender":  "miband-pulse",
		"content": "all set [DONE]",
	})
	if _, ok := withDone["warning"]; ok {
		t.Fatalf("did not expect warning when [DONE] is present, got %+v", withDone)
	}
}

func TestWaitLoopCommandsRetryOnTimeout(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		if hits.Add(1) == 1 {
			_, _ = w.Write([]byte(`{"matched":false,"timeout":true,"last_id":1,"messages":[]}` + "\n"))
			return
		}
		_, _ = w.Write([]byte(`{"matched":true,"timeout":false,"last_id":2,"messages":[{"id":2,"sender":"bot","content":"@health fake \"timeout\":true ok","mentions":["health"],"created_at":"2026-01-01T00:00:00Z"}]}` + "\n"))
	}))
	defer srv.Close()

	_, waitLoopSH, waitLoopPS1 := buildWaitCommands(srv.URL, "room-1", 1, "health")

	if pwshPath, err := exec.LookPath("pwsh"); err == nil {
		hits.Store(0)
		out, err := exec.Command(pwshPath, "-NoProfile", "-Command", waitLoopPS1).CombinedOutput()
		if err != nil {
			t.Fatalf("wait_loop_ps1 failed: %v\noutput: %s", err, out)
		}
		if hits.Load() != 2 {
			t.Fatalf("wait_loop_ps1 hits = %d, want 2; output: %s", hits.Load(), out)
		}
		var parsed map[string]any
		if err := json.Unmarshal(bytes.TrimSpace(out), &parsed); err != nil {
			t.Fatalf("wait_loop_ps1 output is not valid JSON: %v\noutput: %s", err, out)
		}
		if matched, _ := parsed["matched"].(bool); !matched {
			t.Fatalf("wait_loop_ps1 matched = %v, want true; output: %s", parsed["matched"], out)
		}
	}

	if shPath, err := exec.LookPath("sh"); err == nil {
		hits.Store(0)
		out, err := exec.Command(shPath, "-c", waitLoopSH).CombinedOutput()
		if err != nil {
			t.Fatalf("wait_loop_sh failed: %v\noutput: %s", err, out)
		}
		if hits.Load() != 2 {
			t.Fatalf("wait_loop_sh hits = %d, want 2; output: %s", hits.Load(), out)
		}
		var parsed map[string]any
		if err := json.Unmarshal(bytes.TrimSpace(out), &parsed); err != nil {
			t.Fatalf("wait_loop_sh output is not valid JSON: %v\noutput: %s", err, out)
		}
		if matched, _ := parsed["matched"].(bool); !matched {
			t.Fatalf("wait_loop_sh matched = %v, want true; output: %s", parsed["matched"], out)
		}
	}
}
