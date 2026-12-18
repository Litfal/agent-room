package api

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"agent-room/skill"
)

const pluginName = "agent-room"

type pluginManifest struct {
	Name             string   `json:"name"`
	DisplayName      string   `json:"displayName"`
	Description      string   `json:"description"`
	Version          string   `json:"version"`
	SuggestedPrompts []string `json:"suggestedPrompts"`
}

type mcpServerEntry struct {
	URL string `json:"url"`
}

type mcpConfigFile struct {
	MCPServers map[string]mcpServerEntry `json:"mcpServers"`
}

type setupInfoResponse struct {
	BaseURL       string        `json:"base_url"`
	MCPURL        string        `json:"mcp_url"`
	PluginName    string        `json:"plugin_name"`
	InstallPS1URL string        `json:"install_ps1_url"`
	InstallSHURL  string        `json:"install_sh_url"`
	PluginZipURL  string        `json:"plugin_zip_url"`
	SkillURL      string        `json:"skill_url"`
	PowerShellCmd string        `json:"powershell_cmd"`
	BashCmd       string        `json:"bash_cmd"`
	MCPConfig     mcpConfigFile `json:"mcp_config"`
}

func (h *Handler) resolveBaseURL(r *http.Request) string {
	if h.publicURL != "" {
		return sanitizeSingleLine(strings.TrimRight(h.publicURL, "/"))
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	if fwd := firstHeaderValue(r.Header.Get("X-Forwarded-Proto")); fwd == "http" || fwd == "https" {
		scheme = fwd
	}
	host := firstHeaderValue(r.Header.Get("X-Forwarded-Host"))
	if host == "" {
		host = strings.TrimSpace(r.Host)
	}
	if host == "" {
		host = "localhost:8080"
	}
	host = sanitizeSingleLine(strings.TrimRight(host, "/"))
	return scheme + "://" + host
}

func firstHeaderValue(v string) string {
	if v == "" {
		return ""
	}
	if i := strings.IndexByte(v, ','); i >= 0 {
		v = v[:i]
	}
	return strings.TrimSpace(v)
}

func sanitizeSingleLine(s string) string {
	s = strings.ReplaceAll(s, "\r", "")
	s = strings.ReplaceAll(s, "\n", "")
	return strings.TrimSpace(s)
}

func buildMCPConfig(baseURL string) mcpConfigFile {
	return mcpConfigFile{
		MCPServers: map[string]mcpServerEntry{
			pluginName: {
				URL: baseURL + "/mcp",
			},
		},
	}
}

func buildPluginZip(baseURL string) ([]byte, error) {
	manifest := pluginManifest{
		Name:        pluginName,
		DisplayName: "Agent Room",
		Description: "Cross-session multi-agent meeting room MCP server and collaboration skill.",
		Version:     "1.0.0",
		SuggestedPrompts: []string{
			"List active agent-room meeting rooms",
			"Create a new agent-room meeting room and wait for teammates",
			"Join an agent-room meeting room to sync progress",
		},
	}
	manifestBytes, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return nil, err
	}
	manifestBytes = append(manifestBytes, '\n')

	mcpBytes, err := json.MarshalIndent(buildMCPConfig(baseURL), "", "  ")
	if err != nil {
		return nil, err
	}
	mcpBytes = append(mcpBytes, '\n')

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	files := []struct {
		path string
		data []byte
	}{
		{path: pluginName + "/plugin.json", data: manifestBytes},
		{path: pluginName + "/mcp_config.json", data: mcpBytes},
		{path: pluginName + "/skills/" + pluginName + "/SKILL.md", data: []byte(skill.Markdown)},
	}

	for _, f := range files {
		w, err := zw.Create(f.path)
		if err != nil {
			_ = zw.Close()
			return nil, err
		}
		if _, err := w.Write(f.data); err != nil {
			_ = zw.Close()
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func buildPowerShellInstaller(baseURL string) string {
	escapedBase := strings.ReplaceAll(baseURL, "'", "''")
	return fmt.Sprintf(`$ErrorActionPreference = 'Stop'

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$baseUrl = '%s'
$zipUrl = "$baseUrl/api/setup/plugin.zip"
$userHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
$configRoot = Join-Path $userHome '.gemini\config'
$pluginsDir = Join-Path $configRoot 'plugins'
$targetDir = Join-Path $pluginsDir 'agent-room'
$tmpZip = Join-Path ([System.IO.Path]::GetTempPath()) ("agent-room-plugin-" + [guid]::NewGuid().ToString('N') + ".zip")

Write-Host "[agent-room] Installing Antigravity plugin from $baseUrl ..." -ForegroundColor Cyan

New-Item -ItemType Directory -Force -Path $pluginsDir | Out-Null

try {
    Invoke-WebRequest -UseBasicParsing -Uri $zipUrl -OutFile $tmpZip

    if (Test-Path $targetDir) {
        Write-Host "[agent-room] Updating existing plugin at $targetDir ..." -ForegroundColor Yellow
        Remove-Item -Recurse -Force $targetDir
    }

    Expand-Archive -Path $tmpZip -DestinationPath $pluginsDir -Force
} finally {
    if (Test-Path $tmpZip) {
        Remove-Item -Force $tmpZip -ErrorAction SilentlyContinue
    }
}

$pluginJson = Join-Path $targetDir 'plugin.json'
$mcpJson = Join-Path $targetDir 'mcp_config.json'
$skillFile = Join-Path $targetDir 'skills\agent-room\SKILL.md'

if (-not (Test-Path $pluginJson) -or -not (Test-Path $mcpJson) -or -not (Test-Path $skillFile)) {
    throw "Installation verification failed: expected plugin files were not found under $targetDir"
}

Write-Host ""
Write-Host "[agent-room] Installed successfully!" -ForegroundColor Green
Write-Host "  Plugin path : $targetDir"
Write-Host "  MCP URL     : $baseUrl/mcp"

$legacySkill = Join-Path $configRoot 'skills\agent-room\SKILL.md'
if (Test-Path $legacySkill) {
    Write-Host ""
    Write-Host "[Notice] Found standalone skill at $legacySkill." -ForegroundColor Yellow
    Write-Host "         You can remove it if you want the plugin copy to be the single source."
}

$globalMcp = Join-Path $configRoot 'mcp_config.json'
if (Test-Path $globalMcp) {
    $raw = Get-Content -Path $globalMcp -Raw -ErrorAction SilentlyContinue
    if ($raw -and $raw -match '"agent-room"\s*:') {
        Write-Host ""
        Write-Host "[Notice] Found 'agent-room' in $globalMcp." -ForegroundColor Yellow
        Write-Host "         Global MCP server names collide with plugin MCP servers; remove the duplicate entry if needed."
    }
}

Write-Host ""
Write-Host "Next step: Open (or restart/refresh) Antigravity, then try asking:"
Write-Host "  List active agent-room meeting rooms"
`, escapedBase)
}

func buildBashInstaller(baseURL string) string {
	escapedBase := strings.ReplaceAll(baseURL, "'", `'\''`)
	return fmt.Sprintf(`#!/usr/bin/env bash
set -euo pipefail

BASE_URL='%s'
ZIP_URL="${BASE_URL}/api/setup/plugin.zip"
CONFIG_ROOT="${HOME}/.gemini/config"
PLUGINS_DIR="${CONFIG_ROOT}/plugins"
TARGET_DIR="${PLUGINS_DIR}/agent-room"
TMP_ZIP="$(mktemp -t agent-room-plugin.XXXXXX.zip)"

cleanup() {
  rm -f "${TMP_ZIP}"
}
trap cleanup EXIT

echo "[agent-room] Installing Antigravity plugin from ${BASE_URL} ..."
mkdir -p "${PLUGINS_DIR}"
curl -fsSL "${ZIP_URL}" -o "${TMP_ZIP}"

if [ -d "${TARGET_DIR}" ]; then
  echo "[agent-room] Updating existing plugin at ${TARGET_DIR} ..."
  rm -rf "${TARGET_DIR}"
fi

if command -v unzip >/dev/null 2>&1; then
  unzip -qo "${TMP_ZIP}" -d "${PLUGINS_DIR}"
elif command -v python3 >/dev/null 2>&1; then
  python3 -m zipfile -e "${TMP_ZIP}" "${PLUGINS_DIR}"
else
  echo "Error: unzip or python3 is required to extract the plugin archive." >&2
  exit 1
fi

echo ""
echo "[agent-room] Installed successfully!"
echo "  Plugin path : ${TARGET_DIR}"
echo "  MCP URL     : ${BASE_URL}/mcp"
echo ""
echo "Next step: Open (or restart/refresh) Antigravity, then try asking:"
echo "  List active agent-room meeting rooms"
`, escapedBase)
}

func (h *Handler) handleSetupInfo(w http.ResponseWriter, r *http.Request) {
	baseURL := h.resolveBaseURL(r)
	ps1URL := baseURL + "/api/setup/install.ps1"
	shURL := baseURL + "/api/setup/install.sh"
	zipURL := baseURL + "/api/setup/plugin.zip"
	skillURL := baseURL + "/api/setup/skill.md"

	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, setupInfoResponse{
		BaseURL:       baseURL,
		MCPURL:        baseURL + "/mcp",
		PluginName:    pluginName,
		InstallPS1URL: ps1URL,
		InstallSHURL:  shURL,
		PluginZipURL:  zipURL,
		SkillURL:      skillURL,
		PowerShellCmd: fmt.Sprintf("irm %s | iex", ps1URL),
		BashCmd:       fmt.Sprintf("curl -fsSL %s | bash", shURL),
		MCPConfig:     buildMCPConfig(baseURL),
	})
}

func (h *Handler) handleSetupPluginZip(w http.ResponseWriter, r *http.Request) {
	baseURL := h.resolveBaseURL(r)
	data, err := buildPluginZip(baseURL)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to build plugin archive")
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="agent-room-plugin.zip"`)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (h *Handler) handleSetupInstallPS1(w http.ResponseWriter, r *http.Request) {
	baseURL := h.resolveBaseURL(r)
	script := buildPowerShellInstaller(baseURL)
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(script))
}

func (h *Handler) handleSetupInstallSH(w http.ResponseWriter, r *http.Request) {
	baseURL := h.resolveBaseURL(r)
	script := buildBashInstaller(baseURL)
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(script))
}

func (h *Handler) handleSetupSkillMD(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="SKILL.md"`)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(skill.Markdown))
}
