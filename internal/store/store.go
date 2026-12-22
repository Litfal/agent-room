package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// ErrNotFound is returned when a requested room or resource does not exist.
var ErrNotFound = errors.New("not found")

// Room represents an isolated meeting room.
type Room struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Topic     string `json:"topic"`
	Archived  bool   `json:"archived"`
	CreatedAt string `json:"created_at"`
}

// Member represents a participant in a room.
type Member struct {
	RoomID   string `json:"room_id"`
	Name     string `json:"name"`
	Role     string `json:"role"`
	JoinedAt string `json:"joined_at"`
}

// Message represents a single chat message inside a room.
type Message struct {
	ID        int64    `json:"id"`
	RoomID    string   `json:"room_id"`
	Sender    string   `json:"sender"`
	Content   string   `json:"content"`
	Mentions  []string `json:"mentions"`
	CreatedAt string   `json:"created_at"`
}

// Store wraps SQLite persistence for agent-room.
type Store struct {
	db *sql.DB
}

var mentionRe = regexp.MustCompile(`@([A-Za-z0-9_.\-\p{Han}]+)`)

// Open initializes the SQLite database at dbPath and runs schema migrations.
func Open(dbPath string) (*Store, error) {
	if dbPath != ":memory:" && !strings.HasPrefix(dbPath, "file:") {
		dir := filepath.Dir(dbPath)
		if dir != "" && dir != "." {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return nil, fmt.Errorf("create db dir: %w", err)
			}
		}
	}

	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	db.SetMaxOpenConns(1)

	pragmas := []string{
		"PRAGMA journal_mode=WAL;",
		"PRAGMA busy_timeout=5000;",
		"PRAGMA foreign_keys=ON;",
	}
	for _, p := range pragmas {
		if _, err := db.Exec(p); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("exec %s: %w", p, err)
		}
	}

	schema := `
CREATE TABLE IF NOT EXISTS rooms (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    topic       TEXT NOT NULL DEFAULT '',
    archived    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
    room_id     TEXT NOT NULL,
    name        TEXT NOT NULL,
    role        TEXT NOT NULL DEFAULT 'agent',
    joined_at   TEXT NOT NULL,
    PRIMARY KEY (room_id, name),
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id     TEXT NOT NULL,
    sender      TEXT NOT NULL,
    content     TEXT NOT NULL,
    mentions    TEXT NOT NULL DEFAULT '[]',
    created_at  TEXT NOT NULL,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_room_id ON messages(room_id, id);
`
	if _, err := db.Exec(schema); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("migrate schema: %w", err)
	}

	return &Store{db: db}, nil
}

// Close closes the underlying database connection.
func (s *Store) Close() error {
	return s.db.Close()
}

// ParseMentions extracts unique @mentions from message content preserving order.
func ParseMentions(content string) []string {
	matches := mentionRe.FindAllStringSubmatch(content, -1)
	if len(matches) == 0 {
		return []string{}
	}
	seen := make(map[string]struct{}, len(matches))
	out := make([]string, 0, len(matches))
	for _, m := range matches {
		name := m[1]
		if _, ok := seen[name]; ok {
			continue
		}
		seen[name] = struct{}{}
		out = append(out, name)
	}
	return out
}

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%0*x", nBytes*2, time.Now().UnixNano()&((1<<(nBytes*8))-1))
	}
	return hex.EncodeToString(b)
}

// GenerateRandomName returns a random guest name like guest-a3f9.
func GenerateRandomName() string {
	return "guest-" + randomHex(2)
}

// SuggestMemberName returns a name based on base with a random hex suffix that
// does not collide (case-insensitively) with any existing member in the room.
func SuggestMemberName(base string, existing []Member) string {
	base = strings.TrimSpace(base)
	if base == "" {
		base = "guest"
	}
	taken := make(map[string]struct{}, len(existing))
	for _, m := range existing {
		taken[strings.ToLower(m.Name)] = struct{}{}
	}
	for range 16 {
		cand := base + "-" + randomHex(2)
		if _, ok := taken[strings.ToLower(cand)]; !ok {
			return cand
		}
	}
	return base + "-" + randomHex(4)
}

func generateRoomID() string {
	b := make([]byte, 4)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%08x", time.Now().UnixNano()&0xffffffff)
	}
	return hex.EncodeToString(b)
}

// MatchMessage checks whether msg satisfies the wait filter.
func MatchMessage(msg Message, mode, from, me string) bool {
	switch mode {
	case "", "any":
		return true
	case "from":
		return msg.Sender == from
	case "mention":
		if me != "" && strings.EqualFold(msg.Sender, me) {
			return false
		}
		for _, m := range msg.Mentions {
			if strings.EqualFold(m, "all") || (me != "" && strings.EqualFold(m, me)) {
				return true
			}
		}
		return false
	default:
		return false
	}
}

func nowRFC3339() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}

// CreateRoom creates a new meeting room.
func (s *Store) CreateRoom(ctx context.Context, name, topic string) (Room, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Room{}, errors.New("room name is required")
	}
	room := Room{
		ID:        generateRoomID(),
		Name:      name,
		Topic:     strings.TrimSpace(topic),
		Archived:  false,
		CreatedAt: nowRFC3339(),
	}
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO rooms (id, name, topic, archived, created_at) VALUES (?, ?, ?, 0, ?)`,
		room.ID, room.Name, room.Topic, room.CreatedAt,
	)
	if err != nil {
		return Room{}, fmt.Errorf("insert room: %w", err)
	}
	return room, nil
}

// ListRooms searches and lists rooms ordered by newest first.
func (s *Store) ListRooms(ctx context.Context, query string, includeArchived bool) ([]Room, error) {
	var clauses []string
	var args []any

	if !includeArchived {
		clauses = append(clauses, "archived = 0")
	}
	q := strings.TrimSpace(query)
	if q != "" {
		clauses = append(clauses, "(name LIKE ? OR topic LIKE ?)")
		pattern := "%" + q + "%"
		args = append(args, pattern, pattern)
	}

	sqlStr := `SELECT id, name, topic, archived, created_at FROM rooms`
	if len(clauses) > 0 {
		sqlStr += " WHERE " + strings.Join(clauses, " AND ")
	}
	sqlStr += " ORDER BY created_at DESC"

	rows, err := s.db.QueryContext(ctx, sqlStr, args...)
	if err != nil {
		return nil, fmt.Errorf("list rooms: %w", err)
	}
	defer rows.Close()

	rooms := make([]Room, 0)
	for rows.Next() {
		var r Room
		var arch int
		if err := rows.Scan(&r.ID, &r.Name, &r.Topic, &arch, &r.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan room: %w", err)
		}
		r.Archived = arch != 0
		rooms = append(rooms, r)
	}
	return rooms, rows.Err()
}

// GetRoom fetches a room and its joined members.
func (s *Store) GetRoom(ctx context.Context, id string) (Room, []Member, error) {
	var r Room
	var arch int
	err := s.db.QueryRowContext(ctx,
		`SELECT id, name, topic, archived, created_at FROM rooms WHERE id = ?`, id,
	).Scan(&r.ID, &r.Name, &r.Topic, &arch, &r.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return Room{}, nil, ErrNotFound
	}
	if err != nil {
		return Room{}, nil, fmt.Errorf("get room: %w", err)
	}
	r.Archived = arch != 0

	rows, err := s.db.QueryContext(ctx,
		`SELECT room_id, name, role, joined_at FROM members WHERE room_id = ? ORDER BY joined_at ASC`, id,
	)
	if err != nil {
		return Room{}, nil, fmt.Errorf("list members: %w", err)
	}
	defer rows.Close()

	members := make([]Member, 0)
	for rows.Next() {
		var m Member
		if err := rows.Scan(&m.RoomID, &m.Name, &m.Role, &m.JoinedAt); err != nil {
			return Room{}, nil, fmt.Errorf("scan member: %w", err)
		}
		members = append(members, m)
	}
	return r, members, rows.Err()
}

// UpdateRoom updates a room's topic and/or archived status.
func (s *Store) UpdateRoom(ctx context.Context, id string, topic *string, archived *bool) (Room, error) {
	if _, _, err := s.GetRoom(ctx, id); err != nil {
		return Room{}, err
	}
	if topic != nil {
		if _, err := s.db.ExecContext(ctx, `UPDATE rooms SET topic = ? WHERE id = ?`, strings.TrimSpace(*topic), id); err != nil {
			return Room{}, fmt.Errorf("update topic: %w", err)
		}
	}
	if archived != nil {
		archInt := 0
		if *archived {
			archInt = 1
		}
		if _, err := s.db.ExecContext(ctx, `UPDATE rooms SET archived = ? WHERE id = ?`, archInt, id); err != nil {
			return Room{}, fmt.Errorf("update archived: %w", err)
		}
	}
	r, _, err := s.GetRoom(ctx, id)
	return r, err
}

// JoinRoom adds a participant to a room (assigning a random guest name if empty) and returns the latest message ID.
func (s *Store) JoinRoom(ctx context.Context, roomID, name, role string) (Member, int64, error) {
	_, existing, err := s.GetRoom(ctx, roomID)
	if err != nil {
		return Member{}, 0, err
	}

	name = strings.TrimSpace(name)
	if name == "" {
		name = SuggestMemberName("guest", existing)
	}
	role = strings.TrimSpace(role)
	if role != "human" {
		role = "agent"
	}

	now := nowRFC3339()
	if _, err := s.db.ExecContext(ctx,
		`INSERT OR IGNORE INTO members (room_id, name, role, joined_at) VALUES (?, ?, ?, ?)`,
		roomID, name, role, now,
	); err != nil {
		return Member{}, 0, fmt.Errorf("insert member: %w", err)
	}

	var m Member
	if err := s.db.QueryRowContext(ctx,
		`SELECT room_id, name, role, joined_at FROM members WHERE room_id = ? AND name = ?`,
		roomID, name,
	).Scan(&m.RoomID, &m.Name, &m.Role, &m.JoinedAt); err != nil {
		return Member{}, 0, fmt.Errorf("fetch member: %w", err)
	}

	var latestID int64
	if err := s.db.QueryRowContext(ctx,
		`SELECT COALESCE(MAX(id), 0) FROM messages WHERE room_id = ?`, roomID,
	).Scan(&latestID); err != nil {
		return Member{}, 0, fmt.Errorf("latest message id: %w", err)
	}

	return m, latestID, nil
}

// CreateMessage stores a message, ensures the sender is listed as a member, and parses @mentions.
func (s *Store) CreateMessage(ctx context.Context, roomID, sender, content string) (Message, error) {
	if _, _, err := s.GetRoom(ctx, roomID); err != nil {
		return Message{}, err
	}
	sender = strings.TrimSpace(sender)
	if sender == "" {
		return Message{}, errors.New("sender is required")
	}
	if strings.TrimSpace(content) == "" {
		return Message{}, errors.New("content is required")
	}

	mentions := ParseMentions(content)
	mentionsJSON, err := json.Marshal(mentions)
	if err != nil {
		return Message{}, fmt.Errorf("marshal mentions: %w", err)
	}

	now := nowRFC3339()
	if _, err := s.db.ExecContext(ctx,
		`INSERT OR IGNORE INTO members (room_id, name, role, joined_at) VALUES (?, ?, 'agent', ?)`,
		roomID, sender, now,
	); err != nil {
		return Message{}, fmt.Errorf("ensure sender member: %w", err)
	}

	res, err := s.db.ExecContext(ctx,
		`INSERT INTO messages (room_id, sender, content, mentions, created_at) VALUES (?, ?, ?, ?, ?)`,
		roomID, sender, content, string(mentionsJSON), now,
	)
	if err != nil {
		return Message{}, fmt.Errorf("insert message: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return Message{}, fmt.Errorf("last insert id: %w", err)
	}

	return Message{
		ID:        id,
		RoomID:    roomID,
		Sender:    sender,
		Content:   content,
		Mentions:  mentions,
		CreatedAt: now,
	}, nil
}

// ListMessages returns messages in a room with id > afterID ordered ascending.
func (s *Store) ListMessages(ctx context.Context, roomID string, afterID int64, limit int) ([]Message, error) {
	if _, _, err := s.GetRoom(ctx, roomID); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 50
	}
	if limit > 500 {
		limit = 500
	}

	rows, err := s.db.QueryContext(ctx,
		`SELECT id, room_id, sender, content, mentions, created_at
		 FROM messages
		 WHERE room_id = ? AND id > ?
		 ORDER BY id ASC
		 LIMIT ?`,
		roomID, afterID, limit,
	)
	if err != nil {
		return nil, fmt.Errorf("list messages: %w", err)
	}
	defer rows.Close()

	msgs := make([]Message, 0)
	for rows.Next() {
		var m Message
		var mentionsRaw string
		if err := rows.Scan(&m.ID, &m.RoomID, &m.Sender, &m.Content, &mentionsRaw, &m.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan message: %w", err)
		}
		if err := json.Unmarshal([]byte(mentionsRaw), &m.Mentions); err != nil {
			m.Mentions = []string{}
		}
		msgs = append(msgs, m)
	}
	return msgs, rows.Err()
}

// FindMatchingMessages returns all messages after afterID in a room that match the wait criteria.
func (s *Store) FindMatchingMessages(ctx context.Context, roomID string, afterID int64, mode, from, me string) ([]Message, error) {
	msgs, err := s.ListMessages(ctx, roomID, afterID, 500)
	if err != nil {
		return nil, err
	}
	var matched []Message
	for _, m := range msgs {
		if MatchMessage(m, mode, from, me) {
			matched = append(matched, m)
		}
	}
	return matched, nil
}
