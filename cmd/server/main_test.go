package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func TestSPAHandler(t *testing.T) {
	fsys := fstest.MapFS{
		"index.html":    &fstest.MapFile{Data: []byte("<html>spa-index</html>")},
		"assets/app.js": &fstest.MapFile{Data: []byte("console.log('ok')")},
	}
	handler := spaHandler(fsys)

	tests := []struct {
		name     string
		path     string
		wantCode int
		wantBody string
	}{
		{name: "root", path: "/", wantCode: http.StatusOK, wantBody: "spa-index"},
		{name: "static asset", path: "/assets/app.js", wantCode: http.StatusOK, wantBody: "console.log('ok')"},
		{name: "dir without trailing slash", path: "/assets", wantCode: http.StatusOK, wantBody: "spa-index"},
		{name: "dir with trailing slash", path: "/assets/", wantCode: http.StatusOK, wantBody: "spa-index"},
		{name: "spa route fallback", path: "/rooms/abc", wantCode: http.StatusOK, wantBody: "spa-index"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)

			if rec.Code != tc.wantCode {
				t.Fatalf("status = %d, want %d (location=%q)", rec.Code, tc.wantCode, rec.Header().Get("Location"))
			}
			body := rec.Body.String()
			if !strings.Contains(body, tc.wantBody) {
				t.Fatalf("body = %q, want substring %q", body, tc.wantBody)
			}
			if strings.Contains(body, "<pre>") {
				t.Fatalf("unexpected directory listing body: %q", body)
			}
		})
	}

	t.Run("empty fs returns 404", func(t *testing.T) {
		emptyHandler := spaHandler(fstest.MapFS{})
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		rec := httptest.NewRecorder()
		emptyHandler.ServeHTTP(rec, req)

		if rec.Code != http.StatusNotFound {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
		}
	})
}

func TestResolveDefaultDBPath(t *testing.T) {
	touch := func(t *testing.T, p string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", p, err)
		}
		if err := os.WriteFile(p, []byte(""), 0o644); err != nil {
			t.Fatalf("write %s: %v", p, err)
		}
	}

	t.Run("neither exists returns fresh", func(t *testing.T) {
		tmp := t.TempDir()
		cfgDir := filepath.Join(tmp, "cfg")
		legacy := filepath.Join(tmp, "data", "agent-room.db")
		want := filepath.Join(cfgDir, "agent-room", "agent-room.db")

		if got := resolveDefaultDBPath(cfgDir, legacy); got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("legacy exists and fresh missing returns legacy", func(t *testing.T) {
		tmp := t.TempDir()
		cfgDir := filepath.Join(tmp, "cfg")
		legacy := filepath.Join(tmp, "data", "agent-room.db")
		touch(t, legacy)

		if got := resolveDefaultDBPath(cfgDir, legacy); got != legacy {
			t.Fatalf("got %q, want %q", got, legacy)
		}
	})

	t.Run("both exist returns fresh", func(t *testing.T) {
		tmp := t.TempDir()
		cfgDir := filepath.Join(tmp, "cfg")
		legacy := filepath.Join(tmp, "data", "agent-room.db")
		fresh := filepath.Join(cfgDir, "agent-room", "agent-room.db")
		touch(t, legacy)
		touch(t, fresh)

		if got := resolveDefaultDBPath(cfgDir, legacy); got != fresh {
			t.Fatalf("got %q, want %q", got, fresh)
		}
	})

	t.Run("empty cfgDir returns legacy", func(t *testing.T) {
		legacy := filepath.Join("data", "agent-room.db")
		if got := resolveDefaultDBPath("", legacy); got != legacy {
			t.Fatalf("got %q, want %q", got, legacy)
		}
	})
}
