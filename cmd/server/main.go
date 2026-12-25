package main

import (
	"context"
	"errors"
	"flag"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"agent-room/internal/api"
	"agent-room/internal/hub"
	"agent-room/internal/mcp"
	"agent-room/internal/store"
	"agent-room/web"
)

func envOrDefault(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

// defaultDBPath keeps the database under the per-user config directory so the
// binary can run from any working directory. A legacy ./data/agent-room.db
// (pre single-file layout) is reused when the new path does not exist yet.
func defaultDBPath() string {
	legacy := filepath.Join("data", "agent-room.db")
	cfgDir, err := os.UserConfigDir()
	if err != nil {
		return legacy
	}
	return resolveDefaultDBPath(cfgDir, legacy)
}

func resolveDefaultDBPath(cfgDir, legacy string) string {
	if cfgDir == "" {
		return legacy
	}
	fresh := filepath.Join(cfgDir, "agent-room", "agent-room.db")
	if _, err := os.Stat(fresh); errors.Is(err, fs.ErrNotExist) {
		if _, err := os.Stat(legacy); err == nil {
			return legacy
		}
	}
	return fresh
}

func main() {
	openBrowser := flag.Bool("open", false, "open the web UI in the default browser after startup")
	flag.Parse()

	port := envOrDefault("PORT", "8080")
	dbPath := envOrDefault("DB_PATH", defaultDBPath())
	staticDir := envOrDefault("STATIC_DIR", "")
	publicURL := strings.TrimSpace(os.Getenv("PUBLIC_URL"))

	st, err := store.Open(dbPath)
	if err != nil {
		log.Fatalf("open store: %v", err)
	}
	defer func() {
		if err := st.Close(); err != nil {
			log.Printf("close store: %v", err)
		}
	}()

	h := hub.New()
	mux := http.NewServeMux()
	api.NewHandler(st, h).WithPublicURL(publicURL).Register(mux)
	mcp.NewHandler(st, h, publicURL).Register(mux)

	var fsys fs.FS
	if staticDir != "" {
		if info, err := os.Stat(staticDir); err == nil && info.IsDir() {
			fsys = os.DirFS(staticDir)
		}
	}
	if fsys == nil {
		if embedded, ok := web.UI(); ok {
			fsys = embedded
		}
	}
	if fsys != nil {
		mux.Handle("/", spaHandler(fsys))
	} else {
		mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			_, _ = w.Write([]byte("agent-room backend is running. Build web/ (npm ci && npm run build) to serve WebView."))
		})
	}

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}

	ln, err := net.Listen("tcp", ":"+port)
	if err != nil {
		log.Fatalf("listen: %v", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("agent-room listening on :%s (db=%s)", port, dbPath)
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("serve: %v", err)
		}
	}()
	if *openBrowser {
		go openBrowserWindow("http://localhost:" + port)
	}

	<-ctx.Done()
	log.Println("shutting down agent-room...")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("graceful shutdown error: %v", err)
	}
}

func spaHandler(fsys fs.FS) http.Handler {
	fileServer := http.FileServer(http.FS(fsys))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if name == "" || name == "." {
			name = "index.html"
		}
		if info, err := fs.Stat(fsys, name); err == nil && !info.IsDir() {
			fileServer.ServeHTTP(w, r)
			return
		}
		if _, err := fs.Stat(fsys, "index.html"); err == nil {
			http.ServeFileFS(w, r, fsys, "index.html")
			return
		}
		http.NotFound(w, r)
	})
}

func openBrowserWindow(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	_ = cmd.Start()
}
