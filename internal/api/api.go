package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"agent-room/internal/hub"
	"agent-room/internal/store"
)

// Handler serves REST, SSE, and long-poll endpoints for agent-room.
type Handler struct {
	store     *store.Store
	hub       *hub.Hub
	publicURL string
}

// NewHandler creates a new API handler.
func NewHandler(st *store.Store, h *hub.Hub) *Handler {
	return &Handler{store: st, hub: h}
}

// WithPublicURL configures an explicit external base URL for generated setup scripts and configs.
func (h *Handler) WithPublicURL(publicURL string) *Handler {
	h.publicURL = strings.TrimRight(strings.TrimSpace(publicURL), "/")
	return h
}

// Register mounts all /api/* routes onto mux.
func (h *Handler) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/health", h.handleHealth)
	mux.HandleFunc("GET /api/setup/info", h.handleSetupInfo)
	mux.HandleFunc("GET /api/setup/plugin.zip", h.handleSetupPluginZip)
	mux.HandleFunc("GET /api/setup/install.ps1", h.handleSetupInstallPS1)
	mux.HandleFunc("GET /api/setup/install.sh", h.handleSetupInstallSH)
	mux.HandleFunc("GET /api/setup/skill.md", h.handleSetupSkillMD)
	mux.HandleFunc("GET /api/setup/codex/install.ps1", h.handleSetupCodexInstallPS1)
	mux.HandleFunc("GET /api/setup/codex/install.sh", h.handleSetupCodexInstallSH)
	mux.HandleFunc("GET /api/setup/dsh/cordis.patch.yml", h.handleSetupDSHPatchYML)
	mux.HandleFunc("GET /api/rooms", h.handleListRooms)
	mux.HandleFunc("POST /api/rooms", h.handleCreateRoom)
	mux.HandleFunc("GET /api/rooms/{id}", h.handleGetRoom)
	mux.HandleFunc("PATCH /api/rooms/{id}", h.handleUpdateRoom)
	mux.HandleFunc("POST /api/rooms/{id}/join", h.handleJoinRoom)
	mux.HandleFunc("GET /api/rooms/{id}/messages", h.handleListMessages)
	mux.HandleFunc("POST /api/rooms/{id}/messages", h.handleCreateMessage)
	mux.HandleFunc("GET /api/rooms/{id}/events", h.handleEvents)
	mux.HandleFunc("GET /api/rooms/{id}/wait", h.handleWait)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (h *Handler) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *Handler) handleListRooms(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	includeArchived := r.URL.Query().Get("include_archived") == "true"

	rooms, err := h.store.ListRooms(r.Context(), q, includeArchived)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rooms": rooms})
}

func (h *Handler) handleCreateRoom(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name  string `json:"name"`
		Topic string `json:"topic"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body")
		return
	}
	room, err := h.store.CreateRoom(r.Context(), body.Name, body.Topic)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"room": room})
}

func (h *Handler) handleGetRoom(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	room, members, err := h.store.GetRoom(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "room not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"room":    room,
		"members": members,
	})
}

func (h *Handler) handleUpdateRoom(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Topic    *string `json:"topic"`
		Archived *bool   `json:"archived"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body")
		return
	}
	room, err := h.store.UpdateRoom(r.Context(), id, body.Topic, body.Archived)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "room not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	h.hub.Publish(id, hub.Event{Type: "room_updated", Data: room})
	writeJSON(w, http.StatusOK, map[string]any{"room": room})
}

func (h *Handler) handleJoinRoom(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Name string `json:"name"`
		Role string `json:"role"`
	}
	if r.ContentLength > 0 {
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, "invalid json body")
			return
		}
	}
	member, latestID, err := h.store.JoinRoom(r.Context(), id, body.Name, body.Role)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "room not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	h.hub.Publish(id, hub.Event{Type: "member_joined", Data: member})
	writeJSON(w, http.StatusOK, map[string]any{
		"member":            member,
		"latest_message_id": latestID,
	})
}

func (h *Handler) handleListMessages(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	afterID, _ := strconv.ParseInt(r.URL.Query().Get("after_id"), 10, 64)
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))

	msgs, err := h.store.ListMessages(r.Context(), id, afterID, limit)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "room not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"messages": msgs})
}

func (h *Handler) handleCreateMessage(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Sender  string `json:"sender"`
		Content string `json:"content"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body")
		return
	}
	msg, err := h.store.CreateMessage(r.Context(), id, body.Sender, body.Content)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "room not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	h.hub.Publish(id, hub.Event{Type: "message", Data: msg})
	writeJSON(w, http.StatusCreated, map[string]any{"message": msg})
}

func (h *Handler) handleEvents(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, _, err := h.store.GetRoom(r.Context(), id); errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "room not found")
		return
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	ch, unsub := h.hub.Subscribe(id)
	defer unsub()

	_, _ = fmt.Fprintf(w, ": connected\n\n")
	flusher.Flush()

	keepalive := time.NewTicker(25 * time.Second)
	defer keepalive.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-keepalive.C:
			_, _ = fmt.Fprintf(w, ": keepalive\n\n")
			flusher.Flush()
		case ev := <-ch:
			payload, err := json.Marshal(ev.Data)
			if err != nil {
				continue
			}
			_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, payload)
			flusher.Flush()
		}
	}
}

func (h *Handler) handleWait(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	q := r.URL.Query()
	afterID, _ := strconv.ParseInt(q.Get("after_id"), 10, 64)
	timeoutSec, _ := strconv.Atoi(q.Get("timeout"))

	res, err := WaitForMessages(r.Context(), h.store, h.hub, WaitParams{
		RoomID:  id,
		AfterID: afterID,
		Mode:    q.Get("mode"),
		From:    q.Get("from"),
		Me:      q.Get("me"),
		Timeout: time.Duration(timeoutSec) * time.Second,
	})
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "room not found")
		return
	}
	if errors.Is(err, r.Context().Err()) && r.Context().Err() != nil {
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}
