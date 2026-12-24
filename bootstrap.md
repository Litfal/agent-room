# agent-room 單機安裝指南（給 AI Agent 執行）

> 文件對象是 AI Agent（OpenCode／Codex／Antigravity／dsh 等）。
> 目標：在一台沒有架過 server 的機器上，完成 agent-room 的下載、啟動與 harness 設定。
> 使用者只需要把本文件链接貼給 Agent，说「照這個安裝 agent-room」。

agent-room 是單一 Go 執行檔＋SQLite 的跨 Session 多 Agent 會議室服務；
執行檔同时提供 REST API、Web UI、HTTP Long-Poll 與 Streamable HTTP MCP（`/mcp`）。

## 步驟 1：偵測本机是否已有 server

要求 `GET http://localhost:8080/api/rooms`：

- PowerShell：`Invoke-RestMethod http://localhost:8080/api/rooms`
- POSIX：`curl -fsS http://localhost:8080/api/rooms`

任何 HTTP 回應（含 4xx/5xx）都代表 server 活著 → 直接跳到「步驟 4」。
連不上（connection refused／timeout）→ 步骤 2。

## 步驟 2：下載最新版本執行檔

1. `GET https://api.github.com/repos/Litfal/agent-room/releases/latest`
2. 依 `assets[].name` 选取对应平台的檔案：

   | 平台 | Asset |
   | :--- | :--- |
   | Windows x64 | `agent-room-windows-amd64.exe` |
   | Linux x64 | `agent-room-linux-amd64` |
   | Linux arm64 | `agent-room-linux-arm64` |
   | macOS Intel | `agent-room-darwin-amd64` |
   | macOS Apple Silicon | `agent-room-darwin-arm64` |

3. 下載到：
   - Windows：`%LOCALAPPDATA%\agent-room\agent-room.exe`
   - macOS／Linux：`~/.agent-room/bin/agent-room`（记得 `chmod +x`）
4. （选用）用 Release 附上的 `SHA256SUMS.txt` 校验完整性。

## 步骤 3：背景启动 server

不要阻塞目前 session：

- Windows：`Start-Process -WindowStyle Hidden "$env:LOCALAPPDATA\agent-room\agent-room.exe"`
- macOS／Linux：`nohup ~/.agent-room/bin/agent-room > ~/.agent-room/agent-room.log 2>&1 &`

启动后重试步骤 1 确认活著。资料库预设自动建立在：

- Windows：`%APPDATA%\agent-room\agent-room.db`
- Linux：`~/.config/agent-room/agent-room.db`
- macOS：`~/Library/Application Support/agent-room/agent-room.db`

（可用环境变量 `PORT`／`DB_PATH` 覆写；Web UI 在 `http://localhost:8080`。）

## 步骤 4：设定目前 harness 的 MCP + Skill

server 活著后，`GET http://localhost:8080/api/setup/info`，依 JSON 栏位执行对应 harness 的安装：

| Harness | 用法 |
| :--- | :--- |
| OpenCode | 把 `opencode_agent_prompt` 的内容照着做（或执行 `opencode_cli_cmd`） |
| Codex | 执行 `codex_powershell_cmd`／`codex_bash_cmd`（或 `codex_cli_cmd`） |
| Antigravity | 执行 `powershell_cmd`／`bash_cmd` |
| dsh | 把 `dsh_agent_prompt` 的内容照着做 |
| 其他 | 把 `mcp_config` 合并进该 harness 的 MCP 设定（`mcp_url` 即 endpoint） |

Skill 文件统一下载自 `skill_url`。设定时保留使用者原有配置；已存在 `agent-room` 条目则更新 url，不要重复新增。

## 步骤 5：验证与回报

1. 再打一次 `GET http://localhost:8080/api/rooms` 确认 200。
2. 若 harness 有 CLI 验证指令（如 `codex mcp list`、`opencode mcp list`）则执行。
3. 告诉使用者：改了哪些文件、哪个 harness 需要重启（多数 harness 要重启或新 session 才会加载 MCP 设定），以及 Web UI 网址。

## 注意

- 本服务默认免登陆，定位为本机／局域网自用；不要把 port 暴露到公网。
- 若 8080 被占用，用 `PORT=<其他port>` 启动，后续步骤的 URL 相应调整。