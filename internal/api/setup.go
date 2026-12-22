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
	BaseURL            string        `json:"base_url"`
	MCPURL             string        `json:"mcp_url"`
	PluginName         string        `json:"plugin_name"`
	InstallPS1URL      string        `json:"install_ps1_url"`
	InstallSHURL       string        `json:"install_sh_url"`
	PluginZipURL       string        `json:"plugin_zip_url"`
	SkillURL           string        `json:"skill_url"`
	PowerShellCmd      string        `json:"powershell_cmd"`
	BashCmd            string        `json:"bash_cmd"`
	MCPConfig          mcpConfigFile `json:"mcp_config"`
	CodexInstallPS1URL string        `json:"codex_install_ps1_url"`
	CodexInstallSHURL  string        `json:"codex_install_sh_url"`
	CodexPowerShellCmd string        `json:"codex_powershell_cmd"`
	CodexBashCmd       string        `json:"codex_bash_cmd"`
	CodexCLICmd        string        `json:"codex_cli_cmd"`
	CodexMCPTOML       string        `json:"codex_mcp_toml"`
	DSHPatchURL        string        `json:"dsh_patch_url"`
	DSHMCPYAML         string        `json:"dsh_mcp_yaml"`
	DSHAgentPrompt     string        `json:"dsh_agent_prompt"`
	OpenCodeCLICmd     string        `json:"opencode_cli_cmd"`
	OpenCodeMCPJSON    string        `json:"opencode_mcp_json"`
	OpenCodeAgentPrompt string       `json:"opencode_agent_prompt"`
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

func escapeTOMLString(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `"`, `\"`)
	return s
}

func buildCodexMCPTOML(baseURL string) string {
	return fmt.Sprintf("[mcp_servers.%s]\nurl = \"%s\"\n", pluginName, escapeTOMLString(baseURL+"/mcp"))
}

func buildCodexPowerShellInstaller(baseURL string) string {
	escapedBase := strings.ReplaceAll(baseURL, "'", "''")
	return fmt.Sprintf(`$ErrorActionPreference = 'Stop'

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$baseUrl = '%s'
$mcpUrl = "$baseUrl/mcp"
$skillUrl = "$baseUrl/api/setup/skill.md"
$userHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $userHome '.codex' }
$configPath = Join-Path $codexHome 'config.toml'
$skillDir = Join-Path $userHome '.agents\skills\agent-room'
$skillPath = Join-Path $skillDir 'SKILL.md'

Write-Host "[agent-room] Installing Codex MCP config and Skill from $baseUrl ..." -ForegroundColor Cyan

New-Item -ItemType Directory -Force -Path $codexHome | Out-Null
New-Item -ItemType Directory -Force -Path $skillDir | Out-Null

# 1. Download SKILL.md directly as raw UTF-8 bytes
Invoke-WebRequest -UseBasicParsing -Uri $skillUrl -OutFile $skillPath
if (-not (Test-Path $skillPath)) {
    throw "Installation verification failed: $skillPath was not created"
}

# 2. Upsert [mcp_servers.agent-room] in config.toml (UTF-8 without BOM)
$tomlUrl = $mcpUrl.Replace('\', '\\').Replace('"', '\"')
$urlLine = 'url = "' + $tomlUrl + '"'
$headerPattern = '^\s*\[mcp_servers\.(?:agent-room|"agent-room")\](?:\s*#.*)?\s*$'
$anyTablePattern = '^\s*\[.+\](?:\s*#.*)?\s*$'
$urlPattern = '^\s*url\s*='

$lf = [string][char]10
$cr = [string][char]13
$crlf = $cr + $lf
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
if (Test-Path $configPath) {
    $raw = [System.IO.File]::ReadAllText($configPath, $utf8NoBom)
    $newline = if ($raw.Contains($crlf)) { $crlf } else { $lf }
    $normalized = $raw.Replace($crlf, $lf).Replace($cr, $lf)
    $lines = if ($normalized.Length -eq 0) { @() } else { $normalized.Split([char]10) }
    if ($lines.Count -gt 0 -and $lines[$lines.Count - 1] -eq '') {
        $lines = if ($lines.Count -eq 1) { @() } else { $lines[0..($lines.Count - 2)] }
    }

    $out = New-Object System.Collections.Generic.List[string]
    $inSection = $false
    $foundSection = $false
    $replacedUrl = $false

    foreach ($line in $lines) {
        if ($inSection -and $line -match $anyTablePattern) {
            if (-not $replacedUrl) {
                $out.Add($urlLine)
                $replacedUrl = $true
            }
            $inSection = $false
        }

        if ($line -match $headerPattern) {
            $inSection = $true
            $foundSection = $true
            $replacedUrl = $false
            $out.Add($line)
            continue
        }

        if ($inSection -and $line -match $urlPattern) {
            if (-not $replacedUrl) {
                $out.Add($urlLine)
                $replacedUrl = $true
            }
            continue
        }

        $out.Add($line)
    }

    if ($inSection -and -not $replacedUrl) {
        $out.Add($urlLine)
    }

    if (-not $foundSection) {
        if ($out.Count -gt 0 -and $out[$out.Count - 1] -ne '') {
            $out.Add('')
        }
        $out.Add('[mcp_servers.agent-room]')
        $out.Add($urlLine)
    }

    $updated = ($out -join $newline) + $newline
    [System.IO.File]::WriteAllText($configPath, $updated, $utf8NoBom)
    if ($foundSection) {
        Write-Host "[agent-room] Updated [mcp_servers.agent-room] in $configPath" -ForegroundColor Yellow
    }
} else {
    $initial = '[mcp_servers.agent-room]' + $lf + $urlLine + $lf
    [System.IO.File]::WriteAllText($configPath, $initial, $utf8NoBom)
}

Write-Host ""
Write-Host "[agent-room] Installed successfully for Codex!" -ForegroundColor Green
Write-Host "  MCP config : $configPath"
Write-Host "  MCP URL    : $mcpUrl"
Write-Host "  Skill path : $skillPath"

$legacyCodexSkill = Join-Path $codexHome 'skills\agent-room\SKILL.md'
if (Test-Path $legacyCodexSkill) {
    Write-Host ""
    Write-Host "[Notice] Found an existing skill at $legacyCodexSkill." -ForegroundColor Yellow
    Write-Host "         You can remove it if you want ~/.agents/skills/agent-room/SKILL.md to be the single source."
}

Write-Host ""
Write-Host "Next step: Restart Codex app (or start a new session), then try asking:"
Write-Host "  List active agent-room meeting rooms"
Write-Host "You can also verify with: codex mcp list"
`, escapedBase)
}

func buildCodexBashInstaller(baseURL string) string {
	escapedBase := strings.ReplaceAll(baseURL, "'", `'\''`)
	return fmt.Sprintf(`#!/usr/bin/env bash
set -euo pipefail

BASE_URL='%s'
MCP_URL="${BASE_URL}/mcp"
SKILL_URL="${BASE_URL}/api/setup/skill.md"
CODEX_HOME="${CODEX_HOME:-${HOME}/.codex}"
CONFIG_PATH="${CODEX_HOME}/config.toml"
SKILL_DIR="${HOME}/.agents/skills/agent-room"
SKILL_PATH="${SKILL_DIR}/SKILL.md"

echo "[agent-room] Installing Codex MCP config and Skill from ${BASE_URL} ..."
mkdir -p "${CODEX_HOME}" "${SKILL_DIR}"

# 1. Download SKILL.md
curl -fsSL "${SKILL_URL}" -o "${SKILL_PATH}"

# 2. Upsert [mcp_servers.agent-room] in config.toml
TOML_URL="$(printf '%%s' "${MCP_URL}" | sed 's/\\/\\\\/g; s/"/\\"/g')"
URL_LINE="url = \"${TOML_URL}\""

if [ -f "${CONFIG_PATH}" ]; then
  TMP_CFG="$(mktemp "${CODEX_HOME}/config.toml.XXXXXX")"
  trap 'rm -f "${TMP_CFG}"' EXIT
  awk -v url_line="${URL_LINE}" '
    BEGIN { in_sec = 0; found = 0; replaced = 0; last_empty = 1 }
    {
      sub(/\r$/, "")
      if (in_sec && $0 ~ /^[[:space:]]*\[.+\]([[:space:]]*#.*)?[[:space:]]*$/) {
        if (!replaced) { print url_line; replaced = 1 }
        in_sec = 0
      }
      if ($0 ~ /^[[:space:]]*\[mcp_servers\.("agent-room"|agent-room)\]([[:space:]]*#.*)?[[:space:]]*$/) {
        in_sec = 1; found = 1; replaced = 0
        print $0
        last_empty = 0
        next
      }
      if (in_sec && $0 ~ /^[[:space:]]*url[[:space:]]*=/) {
        if (!replaced) { print url_line; replaced = 1 }
        last_empty = 0
        next
      }
      print $0
      last_empty = ($0 == "")
    }
    END {
      if (in_sec && !replaced) { print url_line }
      if (!found) {
        if (NR > 0 && !last_empty) { print "" }
        print "[mcp_servers.agent-room]"
        print url_line
      }
    }
  ' "${CONFIG_PATH}" > "${TMP_CFG}"
  mv "${TMP_CFG}" "${CONFIG_PATH}"
  trap - EXIT
else
  printf '[mcp_servers.agent-room]\n%%s\n' "${URL_LINE}" > "${CONFIG_PATH}"
fi

echo ""
echo "[agent-room] Installed successfully for Codex!"
echo "  MCP config : ${CONFIG_PATH}"
echo "  MCP URL    : ${MCP_URL}"
echo "  Skill path : ${SKILL_PATH}"
if [ -f "${CODEX_HOME}/skills/agent-room/SKILL.md" ]; then
  echo ""
  echo "[Notice] Found an existing skill at ${CODEX_HOME}/skills/agent-room/SKILL.md."
  echo "         You can remove it if you want ~/.agents/skills/agent-room/SKILL.md to be the single source."
fi
echo ""
echo "Next step: Restart Codex app (or start a new session), then try asking:"
echo "  List active agent-room meeting rooms"
echo "You can also verify with: codex mcp list"
`, escapedBase)
}

func escapeYAMLSingleQuoted(s string) string {
	return strings.ReplaceAll(s, "'", "''")
}

func buildDSHPatchYML(baseURL string) string {
	mcpURL := escapeYAMLSingleQuoted(baseURL + "/mcp")
	return fmt.Sprintf(`- insert:
    - id: mcp-%s
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: %s
        transport: streamable-http
        url: '%s'
`, pluginName, pluginName, mcpURL)
}

func buildDSHAgentPrompt(baseURL string) string {
	skillURL := baseURL + "/api/setup/skill.md"
	patchURL := baseURL + "/api/setup/dsh/cordis.patch.yml"
	return fmt.Sprintf(`請幫我在目前的 DeepSeek Harness (dsh) 環境安裝 agent-room 的 MCP 與 Skill：
1. 下載 %s 並存到 ~/.agents/skills/agent-room/SKILL.md（不要多包一層資料夾）。
2. 讀取 %s，並將裡面的 mcp-agent-room (@deepseek-ai/dsh-mcp-client) 合併進目前使用的 dsh profile 之 cordis.patch.yml（例如 ~/.dsh/profiles/web/cordis.patch.yml；若已存在 id: mcp-agent-room 則更新 url，避免重複）。
3. 完成後告訴我你修改了哪些檔案，以及如何驗證（例如 dsh doctor 或重啟後檢查 mcp__agent-room__room_list）。`, skillURL, patchURL)
}

func buildOpenCodeMCPJSON(baseURL string) string {
	cfg := map[string]any{
		"mcp": map[string]any{
			pluginName: map[string]any{
				"type":    "remote",
				"url":     baseURL + "/mcp",
				"enabled": true,
			},
		},
	}
	b, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return ""
	}
	return string(b) + "\n"
}

func buildOpenCodeAgentPrompt(baseURL string) string {
	skillURL := baseURL + "/api/setup/skill.md"
	mcpURL := baseURL + "/mcp"
	return fmt.Sprintf(`請幫我在目前的 OpenCode 環境安裝 agent-room 的 MCP 與 Skill：
1. 下載 %s 並存到 ~/.agents/skills/agent-room/SKILL.md（不要多包一層資料夾）。
2. 檢查全域設定檔（例如 ~/.config/opencode/opencode.json 或 opencode.jsonc；若尚未建立則建立 ~/.config/opencode/opencode.json），並保留原有註解與設定。
3. 確認目前的 OpenCode 版本結構後，合併以下 remote MCP 設定（若已存在 agent-room 則更新 url，避免重複）：
   - OpenCode 1.x：放在 "mcp"."agent-room"
   - OpenCode 2.x：放在 "mcp"."servers"."agent-room"
   內容為：{"type": "remote", "url": "%s", "enabled": true}
4. 完成後告訴我你修改了哪些檔案，以及如何驗證（例如重啟 OpenCode 或執行 opencode mcp list）。`, skillURL, mcpURL)
}

func (h *Handler) handleSetupInfo(w http.ResponseWriter, r *http.Request) {
	baseURL := h.resolveBaseURL(r)
	ps1URL := baseURL + "/api/setup/install.ps1"
	shURL := baseURL + "/api/setup/install.sh"
	zipURL := baseURL + "/api/setup/plugin.zip"
	skillURL := baseURL + "/api/setup/skill.md"
	codexPS1URL := baseURL + "/api/setup/codex/install.ps1"
	codexSHURL := baseURL + "/api/setup/codex/install.sh"
	dshPatchURL := baseURL + "/api/setup/dsh/cordis.patch.yml"
	mcpURL := baseURL + "/mcp"

	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, setupInfoResponse{
		BaseURL:            baseURL,
		MCPURL:             mcpURL,
		PluginName:         pluginName,
		InstallPS1URL:      ps1URL,
		InstallSHURL:       shURL,
		PluginZipURL:       zipURL,
		SkillURL:           skillURL,
		PowerShellCmd:      fmt.Sprintf("irm %s | iex", ps1URL),
		BashCmd:            fmt.Sprintf("curl -fsSL %s | bash", shURL),
		MCPConfig:          buildMCPConfig(baseURL),
		CodexInstallPS1URL: codexPS1URL,
		CodexInstallSHURL:  codexSHURL,
		CodexPowerShellCmd: fmt.Sprintf("irm %s | iex", codexPS1URL),
		CodexBashCmd:       fmt.Sprintf("curl -fsSL %s | bash", codexSHURL),
		CodexCLICmd:        fmt.Sprintf("codex mcp add %s --url %s", pluginName, mcpURL),
		CodexMCPTOML:       buildCodexMCPTOML(baseURL),
		DSHPatchURL:        dshPatchURL,
		DSHMCPYAML:         buildDSHPatchYML(baseURL),
		DSHAgentPrompt:     buildDSHAgentPrompt(baseURL),
		OpenCodeCLICmd:     fmt.Sprintf("opencode mcp add %s --url %s", pluginName, mcpURL),
		OpenCodeMCPJSON:    buildOpenCodeMCPJSON(baseURL),
		OpenCodeAgentPrompt: buildOpenCodeAgentPrompt(baseURL),
	})
}

func (h *Handler) handleSetupDSHPatchYML(w http.ResponseWriter, r *http.Request) {
	baseURL := h.resolveBaseURL(r)
	patch := buildDSHPatchYML(baseURL)
	w.Header().Set("Content-Type", "text/yaml; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(patch))
}

func (h *Handler) handleSetupCodexInstallPS1(w http.ResponseWriter, r *http.Request) {
	baseURL := h.resolveBaseURL(r)
	script := buildCodexPowerShellInstaller(baseURL)
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(script))
}

func (h *Handler) handleSetupCodexInstallSH(w http.ResponseWriter, r *http.Request) {
	baseURL := h.resolveBaseURL(r)
	script := buildCodexBashInstaller(baseURL)
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(script))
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
