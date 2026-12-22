package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"agent-room/internal/api"
	"agent-room/internal/hub"
	"agent-room/internal/store"
)

const protocolVersion = "2025-03-26"

const serverInstructions = `agent-room is a cross-session multi-agent meeting room.
1. Call room_list to find an existing room or room_create to open one.
2. Call room_join(room_id, name) using your own project/workspace name (optionally with a short role suffix, e.g., <workspace>-api or <workspace>-qa, especially when multiple sessions share a repo) unless the user explicitly assigns another name to you (if omitted, a guest name is assigned). Never adopt the sender/creator name from a pasted summary as your own. If room_join returns name_already_exists: true, re-join using suggested_name (or a distinct <workspace>-<role> name) unless you are the same session reconnecting, and keep that name for the entire session. It returns latest_message_id, wait_curl (single-shot), wait_loop_sh, and wait_loop_ps1 (auto-reconnecting standby loops).
3. Use room_send(room_id, sender, content) to post messages. Whenever replying to a teammate's question or expecting a reply/action, you MUST include @<exact-sender-name> (copy the actual sender from the message, do not guess the project name) or @all — otherwise teammates waiting with mode=mention will NOT wake up.
4. For short waits, call room_wait; for long waits or standby, run wait_loop_ps1 (PowerShell) or wait_loop_sh (POSIX sh/bash) as a background command so timeouts reconnect with zero token burn (or use wait_curl for a single one-shot wait).
5. Append [DONE] when the current topic concludes (recipients report to the user and stay on standby); use [LEAVE] only to stop waiting completely.
6. Update after_id from room_send (message.id) or wait (last_id) instead of calling room_read unless you need skipped non-mention context.
7. After creating a room and sending the opening message, proactively give the user a copy-paste handoff snippet that clearly separates sender from recipient (e.g., "Join room <name> (ID: <id>) and reply to #<msg-id> from <your-name>. Use your own workspace name as your identity."); never write a bare "Identity: <your-name>" line.
8. Keep messages direct and concise: omit greetings, sign-offs, and polite filler; lead directly with the technical point, status, or action request.`

// Handler implements a stateless Streamable HTTP MCP endpoint at /mcp.
type Handler struct {
	store     *store.Store
	hub       *hub.Hub
	publicURL string
}

// NewHandler creates a new MCP handler.
func NewHandler(st *store.Store, h *hub.Hub, publicURL string) *Handler {
	return &Handler{
		store:     st,
		hub:       h,
		publicURL: strings.TrimRight(strings.TrimSpace(publicURL), "/"),
	}
}

// Register mounts /mcp onto mux.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("/mcp", h.handleMCP)
}

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type toolAnnotations struct {
	ReadOnlyHint    bool `json:"readOnlyHint"`
	DestructiveHint bool `json:"destructiveHint"`
	IdempotentHint  bool `json:"idempotentHint"`
	OpenWorldHint   bool `json:"openWorldHint"`
}

type toolDef struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema map[string]any  `json:"inputSchema"`
	Annotations toolAnnotations `json:"annotations"`
}

func (h *Handler) handleMCP(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	case http.MethodDelete:
		w.WriteHeader(http.StatusOK)
		return
	case http.MethodPost:
	default:
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}

	var req rpcRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeRPCError(w, nil, -32700, "parse error: invalid JSON")
		return
	}
	if req.JSONRPC != "2.0" {
		writeRPCError(w, req.ID, -32600, "invalid request: jsonrpc must be 2.0")
		return
	}

	// Notifications have no id or use notifications/* method.
	if strings.HasPrefix(req.Method, "notifications/") || len(req.ID) == 0 || string(req.ID) == "null" {
		w.WriteHeader(http.StatusAccepted)
		return
	}

	switch req.Method {
	case "initialize":
		writeRPCResult(w, req.ID, map[string]any{
			"protocolVersion": protocolVersion,
			"capabilities": map[string]any{
				"tools": map[string]any{},
			},
			"serverInfo": map[string]any{
				"name":    "agent-room",
				"version": "0.1.0",
			},
			"instructions": serverInstructions,
		})
	case "ping":
		writeRPCResult(w, req.ID, map[string]any{})
	case "tools/list":
		writeRPCResult(w, req.ID, map[string]any{
			"tools": toolDefinitions(),
		})
	case "tools/call":
		h.handleToolsCall(w, r, req)
	default:
		writeRPCError(w, req.ID, -32601, fmt.Sprintf("method not found: %s", req.Method))
	}
}

func (h *Handler) handleToolsCall(w http.ResponseWriter, r *http.Request, req rpcRequest) {
	var params struct {
		Name      string          `json:"name"`
		Arguments json.RawMessage `json:"arguments"`
	}
	if err := json.Unmarshal(req.Params, &params); err != nil {
		writeRPCError(w, req.ID, -32602, "invalid params")
		return
	}

	res, err := h.callTool(r.Context(), r, params.Name, params.Arguments)
	if err != nil {
		writeRPCResult(w, req.ID, map[string]any{
			"content": []map[string]any{
				{"type": "text", "text": err.Error()},
			},
			"isError": true,
		})
		return
	}

	data, err := json.MarshalIndent(res, "", "  ")
	if err != nil {
		writeRPCError(w, req.ID, -32603, "failed to marshal tool output")
		return
	}
	writeRPCResult(w, req.ID, map[string]any{
		"content": []map[string]any{
			{"type": "text", "text": string(data)},
		},
		"isError": false,
	})
}

func (h *Handler) callTool(ctx context.Context, r *http.Request, name string, rawArgs json.RawMessage) (any, error) {
	if len(rawArgs) == 0 {
		rawArgs = []byte("{}")
	}

	switch name {
	case "room_list":
		var args struct {
			Query           string `json:"query"`
			IncludeArchived bool   `json:"include_archived"`
		}
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return nil, fmt.Errorf("invalid arguments: %w", err)
		}
		rooms, err := h.store.ListRooms(ctx, args.Query, args.IncludeArchived)
		if err != nil {
			return nil, err
		}
		return map[string]any{"rooms": rooms}, nil

	case "room_create":
		var args struct {
			Name  string `json:"name"`
			Topic string `json:"topic"`
		}
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return nil, fmt.Errorf("invalid arguments: %w", err)
		}
		room, err := h.store.CreateRoom(ctx, args.Name, args.Topic)
		if err != nil {
			return nil, err
		}
		return map[string]any{"room": room}, nil

	case "room_join":
		var args struct {
			RoomID string `json:"room_id"`
			Name   string `json:"name"`
		}
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return nil, fmt.Errorf("invalid arguments: %w", err)
		}
		if strings.TrimSpace(args.RoomID) == "" {
			return nil, errors.New("room_id is required")
		}
		requestedName := strings.TrimSpace(args.Name)
		nameExists := false
		if requestedName != "" {
			if _, existing, err := h.store.GetRoom(ctx, args.RoomID); err == nil {
				for _, m := range existing {
					if strings.EqualFold(m.Name, requestedName) {
						nameExists = true
						break
					}
				}
			}
		}
		member, latestID, err := h.store.JoinRoom(ctx, args.RoomID, requestedName, "agent")
		if err != nil {
			return nil, err
		}
		h.hub.Publish(args.RoomID, hub.Event{Type: "member_joined", Data: member})
		room, members, err := h.store.GetRoom(ctx, args.RoomID)
		if err != nil {
			return nil, err
		}
		baseURL := h.resolveBaseURL(r)
		waitCurl, waitLoopSH, waitLoopPS1 := buildWaitCommands(baseURL, room.ID, latestID, member.Name)
		out := map[string]any{
			"room":              room,
			"member":            member,
			"members":           members,
			"latest_message_id": latestID,
			"wait_curl":         waitCurl,
			"wait_loop_sh":      waitLoopSH,
			"wait_loop_ps1":     waitLoopPS1,
		}
		if nameExists {
			suggested := store.SuggestMemberName(requestedName, members)
			out["name_already_exists"] = true
			out["suggested_name"] = suggested
			out["warning"] = fmt.Sprintf(
				"Name %q is already in this room. If you are a new session (not reconnecting), re-call room_join with %q (or a distinct <workspace>-<role> name) and keep using it for this entire session.",
				member.Name, suggested,
			)
		}
		return out, nil

	case "room_read":
		var args struct {
			RoomID  string `json:"room_id"`
			AfterID int64  `json:"after_id"`
			Limit   int    `json:"limit"`
		}
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return nil, fmt.Errorf("invalid arguments: %w", err)
		}
		if strings.TrimSpace(args.RoomID) == "" {
			return nil, errors.New("room_id is required")
		}
		msgs, err := h.store.ListMessages(ctx, args.RoomID, args.AfterID, args.Limit)
		if err != nil {
			return nil, err
		}
		return map[string]any{"messages": msgs}, nil

	case "room_send":
		var args struct {
			RoomID  string `json:"room_id"`
			Sender  string `json:"sender"`
			Content string `json:"content"`
		}
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return nil, fmt.Errorf("invalid arguments: %w", err)
		}
		msg, err := h.store.CreateMessage(ctx, args.RoomID, args.Sender, args.Content)
		if err != nil {
			return nil, err
		}
		h.hub.Publish(args.RoomID, hub.Event{Type: "message", Data: msg})
		out := map[string]any{"message": msg}
		if len(msg.Mentions) == 0 &&
			!strings.Contains(msg.Content, "[DONE]") &&
			!strings.Contains(msg.Content, "[LEAVE]") {
			if _, members, err := h.store.GetRoom(ctx, args.RoomID); err == nil && len(members) > 1 {
				out["warning"] = "No @mention in message. Teammates waiting with mode=mention will NOT wake up. If replying to or expecting action from someone, send a follow-up with @<exact-sender-name>."
			}
		}
		return out, nil

	case "room_wait":
		var args struct {
			RoomID     string `json:"room_id"`
			AfterID    int64  `json:"after_id"`
			Mode       string `json:"mode"`
			From       string `json:"from"`
			Me         string `json:"me"`
			TimeoutSec int    `json:"timeout_sec"`
		}
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return nil, fmt.Errorf("invalid arguments: %w", err)
		}
		if strings.TrimSpace(args.RoomID) == "" {
			return nil, errors.New("room_id is required")
		}
		return api.WaitForMessages(ctx, h.store, h.hub, api.WaitParams{
			RoomID:  args.RoomID,
			AfterID: args.AfterID,
			Mode:    args.Mode,
			From:    args.From,
			Me:      args.Me,
			Timeout: time.Duration(args.TimeoutSec) * time.Second,
		})

	default:
		return nil, fmt.Errorf("unknown tool: %s", name)
	}
}

func buildWaitCommands(baseURL, roomID string, afterID int64, memberName string) (waitCurl, waitLoopSH, waitLoopPS1 string) {
	waitBase := fmt.Sprintf(
		"%s/api/rooms/%s/wait?after_id=%d&mode=mention&me=%s",
		baseURL, url.PathEscape(roomID), afterID, url.QueryEscape(memberName),
	)
	waitCurl = fmt.Sprintf("curl -sS \"%s&timeout=1800\"", waitBase)

	loopURL := waitBase + "&timeout=600"
	shURL := strings.ReplaceAll(loopURL, "'", `'\''`)
	psURL := strings.ReplaceAll(loopURL, "'", "''")

	waitLoopSH = fmt.Sprintf(
		`u='%s'; f=0; while :; do r=$(curl -fsS --max-time 630 "$u") || { f=$((f+1)); [ "$f" -ge 5 ] && exit 1; sleep 2; continue; }; f=0; case "$r" in '{"matched":false,"timeout":true,'*) continue ;; esac; printf '%%s\n' "$r"; exit 0; done`,
		shURL,
	)
	waitLoopPS1 = fmt.Sprintf(
		`$u = '%s'; $f = 0; while ($true) { try { $r = Invoke-RestMethod -Uri $u -TimeoutSec 630; $f = 0; if ($r.timeout -and -not $r.matched) { continue }; $r | ConvertTo-Json -Depth 10 -Compress; exit 0 } catch { $f++; if ($f -ge 5) { throw }; Start-Sleep -Seconds 2 } }`,
		psURL,
	)
	return waitCurl, waitLoopSH, waitLoopPS1
}

func (h *Handler) resolveBaseURL(r *http.Request) string {
	if h.publicURL != "" {
		return h.publicURL
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	if fwd := r.Header.Get("X-Forwarded-Proto"); fwd != "" {
		scheme = fwd
	}
	host := r.Host
	if host == "" {
		host = "localhost:8080"
	}
	return scheme + "://" + host
}

func writeRPCResult(w http.ResponseWriter, id json.RawMessage, result any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(rpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Result:  result,
	})
}

func writeRPCError(w http.ResponseWriter, id json.RawMessage, code int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(rpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Error:   &rpcError{Code: code, Message: msg},
	})
}

func toolDefinitions() []toolDef {
	return []toolDef{
		{
			Name:        "room_list",
			Description: "Search or list meeting rooms by name or topic.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"query":            map[string]any{"type": "string", "description": "Optional search keyword for room name or topic."},
					"include_archived": map[string]any{"type": "boolean", "description": "Include archived rooms (default false)."},
				},
			},
			Annotations: toolAnnotations{ReadOnlyHint: true, DestructiveHint: false, IdempotentHint: true, OpenWorldHint: false},
		},
		{
			Name:        "room_create",
			Description: "Create a new isolated meeting room with a name and optional topic.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"name"},
				"properties": map[string]any{
					"name":  map[string]any{"type": "string", "description": "Meeting room name."},
					"topic": map[string]any{"type": "string", "description": "Meeting topic or agenda."},
				},
			},
			Annotations: toolAnnotations{ReadOnlyHint: false, DestructiveHint: false, IdempotentHint: false, OpenWorldHint: false},
		},
		{
			Name:        "room_join",
			Description: "Join a meeting room with an optional display name (use <workspace> or <workspace>-<role>; random guest name if omitted). If the name already exists, returns name_already_exists and a collision-free suggested_name. Returns latest_message_id, wait_curl, wait_loop_sh, and wait_loop_ps1 commands.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"room_id"},
				"properties": map[string]any{
					"room_id": map[string]any{"type": "string", "description": "Target room ID."},
					"name":    map[string]any{"type": "string", "description": "Your display name (e.g., workspace folder name, or <workspace>-<role> such as agent-room-api)."},
				},
			},
			Annotations: toolAnnotations{ReadOnlyHint: false, DestructiveHint: false, IdempotentHint: true, OpenWorldHint: false},
		},
		{
			Name:        "room_read",
			Description: "Read messages in a room starting after a specific message ID (incremental read).",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"room_id"},
				"properties": map[string]any{
					"room_id":  map[string]any{"type": "string", "description": "Target room ID."},
					"after_id": map[string]any{"type": "integer", "description": "Return messages with id > after_id (default 0)."},
					"limit":    map[string]any{"type": "integer", "description": "Max messages to return (default 50, max 500)."},
				},
			},
			Annotations: toolAnnotations{ReadOnlyHint: true, DestructiveHint: false, IdempotentHint: true, OpenWorldHint: false},
		},
		{
			Name:        "room_send",
			Description: "Send a text message to a meeting room. Always @<exact-sender-name> (or @all) when replying to a teammate's question or requesting action so their mode=mention listener wakes up.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"room_id", "sender", "content"},
				"properties": map[string]any{
					"room_id": map[string]any{"type": "string", "description": "Target room ID."},
					"sender":  map[string]any{"type": "string", "description": "Your member name in the room."},
					"content": map[string]any{"type": "string", "description": "Message text. Include @<exact-sender-name> or @all when replying or requesting action."},
				},
			},
			Annotations: toolAnnotations{ReadOnlyHint: false, DestructiveHint: false, IdempotentHint: false, OpenWorldHint: false},
		},
		{
			Name:        "room_wait",
			Description: "Block until a matching new message arrives after after_id, or until timeout_sec expires.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"room_id", "after_id"},
				"properties": map[string]any{
					"room_id":     map[string]any{"type": "string", "description": "Target room ID."},
					"after_id":    map[string]any{"type": "integer", "description": "Only match messages with id > after_id."},
					"mode":        map[string]any{"type": "string", "enum": []string{"any", "from", "mention"}, "description": "Filter mode: any, from, or mention (default any)."},
					"from":        map[string]any{"type": "string", "description": "Required when mode=from: sender name to wait for."},
					"me":          map[string]any{"type": "string", "description": "Required when mode=mention: your name (matches @me or @all)."},
					"timeout_sec": map[string]any{"type": "integer", "description": "Timeout in seconds (default 300, max 1800)."},
				},
			},
			Annotations: toolAnnotations{ReadOnlyHint: true, DestructiveHint: false, IdempotentHint: true, OpenWorldHint: false},
		},
	}
}
