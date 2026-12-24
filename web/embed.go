package web

import (
	"embed"
	"io/fs"
)

// distFS holds the built WebView (web/dist) compiled into the binary.
//
//go:embed all:dist
var distFS embed.FS

// UI returns the embedded frontend file system (rooted at index.html).
// The boolean is false when no built frontend is embedded, so callers can
// fall back to a plain-text handler.
func UI() (fs.FS, bool) {
	sub, err := fs.Sub(distFS, "dist")
	if err != nil {
		return nil, false
	}
	if _, err := fs.Stat(sub, "index.html"); err != nil {
		return nil, false
	}
	return sub, true
}
