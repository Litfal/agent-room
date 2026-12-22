package api

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"agent-room/internal/hub"
	"agent-room/internal/store"
	"agent-room/skill"
)

func newSetupTestServer(t *testing.T, publicURL string) *httptest.Server {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "setup_test.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mux := http.NewServeMux()
	NewHandler(st, hub.New()).WithPublicURL(publicURL).Register(mux)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func TestSetupEndpointsDynamicHost(t *testing.T) {
	srv := newSetupTestServer(t, "")

	req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/setup/info", nil)
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	req.Header.Set("X-Forwarded-Proto", "http")
	req.Header.Set("X-Forwarded-Host", "agent-room.local")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/setup/info: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}

	var info setupInfoResponse
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		t.Fatalf("decode info: %v", err)
	}
	if info.BaseURL != "http://agent-room.local" {
		t.Fatalf("base_url = %q, want http://agent-room.local", info.BaseURL)
	}
	if info.MCPURL != "http://agent-room.local/mcp" {
		t.Fatalf("mcp_url = %q, want http://agent-room.local/mcp", info.MCPURL)
	}
	wantCmd := "irm http://agent-room.local/api/setup/install.ps1 | iex"
	if info.PowerShellCmd != wantCmd {
		t.Fatalf("powershell_cmd = %q, want %q", info.PowerShellCmd, wantCmd)
	}
	if got := info.MCPConfig.MCPServers["agent-room"].URL; got != "http://agent-room.local/mcp" {
		t.Fatalf("mcp_config url = %q, want http://agent-room.local/mcp", got)
	}
	wantCodexPS := "irm http://agent-room.local/api/setup/codex/install.ps1 | iex"
	if info.CodexPowerShellCmd != wantCodexPS {
		t.Fatalf("codex_powershell_cmd = %q, want %q", info.CodexPowerShellCmd, wantCodexPS)
	}
	wantCodexSH := "curl -fsSL http://agent-room.local/api/setup/codex/install.sh | bash"
	if info.CodexBashCmd != wantCodexSH {
		t.Fatalf("codex_bash_cmd = %q, want %q", info.CodexBashCmd, wantCodexSH)
	}
	wantCodexCLI := "codex mcp add agent-room --url http://agent-room.local/mcp"
	if info.CodexCLICmd != wantCodexCLI {
		t.Fatalf("codex_cli_cmd = %q, want %q", info.CodexCLICmd, wantCodexCLI)
	}
	wantTOML := "[mcp_servers.agent-room]\nurl = \"http://agent-room.local/mcp\"\n"
	if info.CodexMCPTOML != wantTOML {
		t.Fatalf("codex_mcp_toml = %q, want %q", info.CodexMCPTOML, wantTOML)
	}
	wantDSHPatchURL := "http://agent-room.local/api/setup/dsh/cordis.patch.yml"
	if info.DSHPatchURL != wantDSHPatchURL {
		t.Fatalf("dsh_patch_url = %q, want %q", info.DSHPatchURL, wantDSHPatchURL)
	}
	if !strings.Contains(info.DSHMCPYAML, "@deepseek-ai/dsh-mcp-client") || !strings.Contains(info.DSHMCPYAML, "url: 'http://agent-room.local/mcp'") {
		t.Fatalf("unexpected dsh_mcp_yaml: %q", info.DSHMCPYAML)
	}
	if !strings.Contains(info.DSHAgentPrompt, wantDSHPatchURL) || !strings.Contains(info.DSHAgentPrompt, "http://agent-room.local/api/setup/skill.md") {
		t.Fatalf("unexpected dsh_agent_prompt: %q", info.DSHAgentPrompt)
	}
	wantOpenCodeCLI := "opencode mcp add agent-room --url http://agent-room.local/mcp"
	if info.OpenCodeCLICmd != wantOpenCodeCLI {
		t.Fatalf("opencode_cli_cmd = %q, want %q", info.OpenCodeCLICmd, wantOpenCodeCLI)
	}
	var ocCfg struct {
		MCP map[string]struct {
			Type    string `json:"type"`
			URL     string `json:"url"`
			Enabled bool   `json:"enabled"`
		} `json:"mcp"`
	}
	if err := json.Unmarshal([]byte(info.OpenCodeMCPJSON), &ocCfg); err != nil {
		t.Fatalf("unmarshal opencode_mcp_json: %v (%q)", err, info.OpenCodeMCPJSON)
	}
	ocEntry, ok := ocCfg.MCP["agent-room"]
	if !ok || ocEntry.Type != "remote" || ocEntry.URL != "http://agent-room.local/mcp" || !ocEntry.Enabled {
		t.Fatalf("unexpected opencode_mcp_json entry: %+v", ocCfg)
	}
	if !strings.Contains(info.OpenCodeAgentPrompt, "http://agent-room.local/mcp") || !strings.Contains(info.OpenCodeAgentPrompt, "http://agent-room.local/api/setup/skill.md") {
		t.Fatalf("unexpected opencode_agent_prompt: %q", info.OpenCodeAgentPrompt)
	}
}

func TestSetupPluginZipAndScriptsWithPublicURL(t *testing.T) {
	srv := newSetupTestServer(t, "http://agent-room.local/")

	// 1. Verify plugin.zip contents
	zipResp, err := http.Get(srv.URL + "/api/setup/plugin.zip")
	if err != nil {
		t.Fatalf("GET /api/setup/plugin.zip: %v", err)
	}
	defer zipResp.Body.Close()
	if zipResp.StatusCode != http.StatusOK {
		t.Fatalf("zip status = %d, want 200", zipResp.StatusCode)
	}
	zipBytes, err := io.ReadAll(zipResp.Body)
	if err != nil {
		t.Fatalf("read zip: %v", err)
	}

	zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		t.Fatalf("zip.NewReader: %v", err)
	}

	entries := make(map[string]string, len(zr.File))
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatalf("open zip entry %s: %v", f.Name, err)
		}
		b, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatalf("read zip entry %s: %v", f.Name, err)
		}
		entries[f.Name] = string(b)
	}

	if len(entries) != 3 {
		t.Fatalf("zip entry count = %d, want 3 (%v)", len(entries), entries)
	}

	var manifest pluginManifest
	if err := json.Unmarshal([]byte(entries["agent-room/plugin.json"]), &manifest); err != nil {
		t.Fatalf("parse plugin.json: %v", err)
	}
	if manifest.Name != "agent-room" || manifest.DisplayName == "" {
		t.Fatalf("unexpected manifest: %+v", manifest)
	}

	var mcpCfg mcpConfigFile
	if err := json.Unmarshal([]byte(entries["agent-room/mcp_config.json"]), &mcpCfg); err != nil {
		t.Fatalf("parse mcp_config.json: %v", err)
	}
	if mcpCfg.MCPServers["agent-room"].URL != "http://agent-room.local/mcp" {
		t.Fatalf("unexpected mcp_config url: %+v", mcpCfg)
	}

	if entries["agent-room/skills/agent-room/SKILL.md"] != skill.Markdown {
		t.Fatal("zip SKILL.md does not match embedded skill.Markdown")
	}

	// 2. Verify install.ps1 is pure ASCII and points to publicURL
	psResp, err := http.Get(srv.URL + "/api/setup/install.ps1")
	if err != nil {
		t.Fatalf("GET /api/setup/install.ps1: %v", err)
	}
	defer psResp.Body.Close()
	psBody, _ := io.ReadAll(psResp.Body)
	psText := string(psBody)
	if !strings.Contains(psText, "$baseUrl = 'http://agent-room.local'") {
		t.Fatalf("install.ps1 missing baseUrl: %s", psText)
	}
	for i, b := range psBody {
		if b > 127 {
			t.Fatalf("install.ps1 contains non-ASCII byte 0x%02x at offset %d", b, i)
		}
	}

	// 3. Verify install.sh and skill.md
	shResp, err := http.Get(srv.URL + "/api/setup/install.sh")
	if err != nil {
		t.Fatalf("GET /api/setup/install.sh: %v", err)
	}
	defer shResp.Body.Close()
	shBody, _ := io.ReadAll(shResp.Body)
	if !strings.Contains(string(shBody), "BASE_URL='http://agent-room.local'") {
		t.Fatalf("install.sh missing BASE_URL")
	}

	skillResp, err := http.Get(srv.URL + "/api/setup/skill.md")
	if err != nil {
		t.Fatalf("GET /api/setup/skill.md: %v", err)
	}
	defer skillResp.Body.Close()
	skillBody, _ := io.ReadAll(skillResp.Body)
	if string(skillBody) != skill.Markdown {
		t.Fatal("skill.md endpoint content mismatch")
	}

	// 4. Verify Codex install.ps1 is pure ASCII and points to publicURL
	codexPSResp, err := http.Get(srv.URL + "/api/setup/codex/install.ps1")
	if err != nil {
		t.Fatalf("GET /api/setup/codex/install.ps1: %v", err)
	}
	defer codexPSResp.Body.Close()
	if codexPSResp.StatusCode != http.StatusOK {
		t.Fatalf("codex install.ps1 status = %d, want 200", codexPSResp.StatusCode)
	}
	codexPSBody, _ := io.ReadAll(codexPSResp.Body)
	if !strings.Contains(string(codexPSBody), "$baseUrl = 'http://agent-room.local'") {
		t.Fatalf("codex install.ps1 missing baseUrl: %s", string(codexPSBody))
	}
	for i, b := range codexPSBody {
		if b > 127 {
			t.Fatalf("codex install.ps1 contains non-ASCII byte 0x%02x at offset %d", b, i)
		}
	}

	// 5. Verify Codex install.sh points to publicURL and avoids unescaped printf %
	codexSHResp, err := http.Get(srv.URL + "/api/setup/codex/install.sh")
	if err != nil {
		t.Fatalf("GET /api/setup/codex/install.sh: %v", err)
	}
	defer codexSHResp.Body.Close()
	if codexSHResp.StatusCode != http.StatusOK {
		t.Fatalf("codex install.sh status = %d, want 200", codexSHResp.StatusCode)
	}
	codexSHBody, _ := io.ReadAll(codexSHResp.Body)
	codexSHText := string(codexSHBody)
	if !strings.Contains(codexSHText, "BASE_URL='http://agent-room.local'") {
		t.Fatalf("codex install.sh missing BASE_URL")
	}
	if strings.Contains(codexSHText, "%!") {
		t.Fatalf("codex install.sh contains fmt format error: %s", codexSHText)
	}

	// 6. Verify DeepSeek Harness cordis.patch.yml endpoint
	dshResp, err := http.Get(srv.URL + "/api/setup/dsh/cordis.patch.yml")
	if err != nil {
		t.Fatalf("GET /api/setup/dsh/cordis.patch.yml: %v", err)
	}
	defer dshResp.Body.Close()
	if dshResp.StatusCode != http.StatusOK {
		t.Fatalf("dsh cordis.patch.yml status = %d, want 200", dshResp.StatusCode)
	}
	dshBody, _ := io.ReadAll(dshResp.Body)
	dshText := string(dshBody)
	if !strings.Contains(dshText, "id: mcp-agent-room") || !strings.Contains(dshText, "transport: streamable-http") || !strings.Contains(dshText, "url: 'http://agent-room.local/mcp'") {
		t.Fatalf("unexpected dsh cordis.patch.yml: %s", dshText)
	}
}
