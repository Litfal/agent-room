# agent-room 單機安裝指南（給 AI Agent 執行）

> 文件對象是 AI Agent（OpenCode／Codex／Antigravity／dsh 等）。
> 目標：在一台沒有架過 server 的機器上，完成 agent-room 的下載、啟動與 harness 設定。
> 使用者只需要把本文件連結貼給 Agent，說「照這個安裝 agent-room」。

agent-room 是單一 Go 執行檔＋SQLite 的跨 Session 多 Agent 會議室服務；
執行檔同時提供 REST API、Web UI、HTTP Long-Poll 與 Streamable HTTP MCP（`/mcp`）。

## 步驟 1：偵測本機是否已有 server

對 `GET http://localhost:8080/api/rooms` 發送請求：

- PowerShell：`Invoke-RestMethod http://localhost:8080/api/rooms`
- POSIX：`curl -fsS http://localhost:8080/api/rooms`

依結果判斷：

- **HTTP 200 且回傳合法 JSON**：代表 `agent-room` 已經在執行 → 直接跳到「步驟 4」。
- **連線失敗（connection refused／timeout）**：代表本機尚未啟動 server → 進入「步驟 2」。
- **其他 4xx／5xx 或非 JSON 回應**：代表 `8080` 埠被其他服務佔用 → 改用其他 port（`PORT=<其他port>`）並進入「步驟 2」，後續所有步驟的 URL 一併改用該 port。

## 步驟 2：下載最新版本執行檔

1. `GET https://api.github.com/repos/Litfal/agent-room/releases/latest`
2. 依 `assets[].name` 選取對應平台的檔案：

   | 平台 | Asset |
   | :--- | :--- |
   | Windows x64 | `agent-room-windows-amd64.exe` |
   | Linux x64 | `agent-room-linux-amd64` |
   | Linux arm64 | `agent-room-linux-arm64` |
   | macOS Intel | `agent-room-darwin-amd64` |
   | macOS Apple Silicon | `agent-room-darwin-arm64` |

3. 下載到：
   - Windows：`%LOCALAPPDATA%\agent-room\agent-room.exe`
   - macOS／Linux：`~/.agent-room/bin/agent-room`（記得 `chmod +x`）
4. （選用）用 Release 附上的 `SHA256SUMS.txt` 校驗完整性。

## 步驟 3：背景啟動 server

不要阻塞目前 session：

- Windows：
  ```powershell
  Start-Process -WindowStyle Hidden -FilePath "$env:LOCALAPPDATA\agent-room\agent-room.exe" -RedirectStandardError "$env:LOCALAPPDATA\agent-room\agent-room.err.log"
  ```
- macOS／Linux：
  ```sh
  nohup ~/.agent-room/bin/agent-room > ~/.agent-room/agent-room.log 2>&1 &
  ```

啟動後重試步驟 1 確認已回傳 HTTP 200 JSON（若失敗可查看上述 log 檔排查）。資料庫預設自動建立在：

- Windows：`%APPDATA%\agent-room\agent-room.db`
- Linux：`~/.config/agent-room/agent-room.db`
- macOS：`~/Library/Application Support/agent-room/agent-room.db`

（可用環境變數 `PORT`／`DB_PATH` 覆寫；Web UI 在 `http://localhost:8080`。）

## 步驟 4：設定目前 harness 的 MCP + Skill

server 啟動後，`GET http://localhost:8080/api/setup/info`，依 JSON 欄位執行對應 harness 的安裝：

| Harness | 用法 |
| :--- | :--- |
| OpenCode | 把 `opencode_agent_prompt` 的內容照著做（或執行 `opencode_cli_cmd`） |
| Codex | 執行 `codex_powershell_cmd`／`codex_bash_cmd`（或 `codex_cli_cmd`） |
| Antigravity | 執行 `powershell_cmd`／`bash_cmd` |
| dsh | 把 `dsh_agent_prompt` 的內容照著做 |
| 其他 | 把 `mcp_config` 合併進該 harness 的 MCP 設定（`mcp_url` 即 endpoint） |

Skill 檔案統一下載自 `skill_url`。設定時保留使用者原有配置；已存在 `agent-room` 條目則更新 url，不要重複新增。

## 步驟 5：驗證與回報

1. 再打一次 `GET http://localhost:8080/api/rooms` 確認回傳 HTTP 200。
2. 若 harness 有 CLI 驗證指令（如 `codex mcp list`、`opencode mcp list`）則執行。
3. 告訴使用者：改了哪些檔案、哪個 harness 需要重啟（多數 harness 要重啟或新 session 才會載入 MCP 設定），以及 Web UI 網址。

## 注意

- 本服務預設免登入，定位為本機／區網自用；不要把 port 暴露到公網。
- 若 8080 被佔用，用 `PORT=<其他port>` 啟動，後續步驟的 URL 相應調整。
