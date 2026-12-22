package store

import (
	"context"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "test.db")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestParseMentions(t *testing.T) {
	tests := []struct {
		name    string
		content string
		want    []string
	}{
		{"empty", "hello world", []string{}},
		{"single", "hi @health please check", []string{"health"}},
		{"punctuation_and_dedup", "@miband-pulse @api_v2.0 @miband-pulse @all", []string{"miband-pulse", "api_v2.0", "all"}},
		{"cjk", "請 @小助手 和 @devops_1 幫忙看下", []string{"小助手", "devops_1"}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ParseMentions(tc.content)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("ParseMentions(%q) = %v, want %v", tc.content, got, tc.want)
			}
		})
	}
}

func TestMatchMessage(t *testing.T) {
	msg := Message{
		ID:       1,
		Sender:   "miband-pulse",
		Content:  "@health @all ready",
		Mentions: []string{"health", "all"},
	}

	if !MatchMessage(msg, "any", "", "") {
		t.Fatal("expected any mode to match")
	}
	if !MatchMessage(msg, "from", "miband-pulse", "") {
		t.Fatal("expected from mode to match sender")
	}
	if MatchMessage(msg, "from", "devops", "") {
		t.Fatal("expected from mode not to match different sender")
	}
	if !MatchMessage(msg, "mention", "", "health") {
		t.Fatal("expected mention mode to match @health")
	}
	if !MatchMessage(msg, "mention", "", "devops") {
		t.Fatal("expected mention mode to match @all for devops")
	}
	if MatchMessage(msg, "mention", "", "miband-pulse") {
		t.Fatal("expected mention mode to ignore self-sent @all")
	}
}

func TestRoomLifecycleAndIsolation(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)

	r1, err := st.CreateRoom(ctx, "api-sync", "Sync health and miband")
	if err != nil {
		t.Fatalf("CreateRoom r1: %v", err)
	}
	r2, err := st.CreateRoom(ctx, "devops-deploy", "Release v1")
	if err != nil {
		t.Fatalf("CreateRoom r2: %v", err)
	}

	// Search
	found, err := st.ListRooms(ctx, "miband", false)
	if err != nil || len(found) != 1 || found[0].ID != r1.ID {
		t.Fatalf("ListRooms search got %+v, err=%v", found, err)
	}

	// Join with random name
	guest, latestID, err := st.JoinRoom(ctx, r1.ID, "", "human")
	if err != nil {
		t.Fatalf("JoinRoom random: %v", err)
	}
	if !strings.HasPrefix(guest.Name, "guest-") || guest.Role != "human" || latestID != 0 {
		t.Fatalf("unexpected guest member: %+v, latestID=%d", guest, latestID)
	}

	// Join with explicit name
	m1, _, err := st.JoinRoom(ctx, r1.ID, "health", "agent")
	if err != nil {
		t.Fatalf("JoinRoom explicit: %v", err)
	}
	if m1.Name != "health" {
		t.Fatalf("expected name health, got %s", m1.Name)
	}

	// Messages isolated per room
	msg1, err := st.CreateMessage(ctx, r1.ID, "health", "@miband-pulse need HR endpoint")
	if err != nil {
		t.Fatalf("CreateMessage r1: %v", err)
	}
	_, err = st.CreateMessage(ctx, r2.ID, "devops", "deploying")
	if err != nil {
		t.Fatalf("CreateMessage r2: %v", err)
	}

	r1Msgs, err := st.ListMessages(ctx, r1.ID, 0, 50)
	if err != nil || len(r1Msgs) != 1 || r1Msgs[0].ID != msg1.ID {
		t.Fatalf("r1Msgs = %+v, err=%v", r1Msgs, err)
	}

	// Archive room
	arch := true
	updated, err := st.UpdateRoom(ctx, r1.ID, nil, &arch)
	if err != nil || !updated.Archived {
		t.Fatalf("UpdateRoom archive: %+v, err=%v", updated, err)
	}
	active, err := st.ListRooms(ctx, "", false)
	if err != nil || len(active) != 1 || active[0].ID != r2.ID {
		t.Fatalf("expected only r2 active, got %+v, err=%v", active, err)
	}

	// Missing room
	_, _, err = st.GetRoom(ctx, "nonexistent")
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}
}

func TestSuggestMemberName(t *testing.T) {
	existing := []Member{
		{Name: "agent-room"},
		{Name: "Agent-Room-API"},
	}
	got := SuggestMemberName("agent-room", existing)
	if !strings.HasPrefix(got, "agent-room-") {
		t.Fatalf("SuggestMemberName = %q, want prefix %q", got, "agent-room-")
	}
	for _, m := range existing {
		if strings.EqualFold(got, m.Name) {
			t.Fatalf("SuggestMemberName collided with %q", m.Name)
		}
	}
	if len(got) != len("agent-room-")+4 {
		t.Fatalf("SuggestMemberName = %q, want 4-hex suffix", got)
	}

	guest := SuggestMemberName("  ", nil)
	if !strings.HasPrefix(guest, "guest-") {
		t.Fatalf("SuggestMemberName blank = %q, want prefix guest-", guest)
	}
}
