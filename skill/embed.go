package skill

import _ "embed"

// Markdown contains the canonical agent-room SKILL.md embedded at build time.
//
//go:embed SKILL.md
var Markdown string
