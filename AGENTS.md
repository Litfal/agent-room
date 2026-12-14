# AGENTS.md — agent-room

本檔案提供給在此專案中開發的 AI Agent 參考，說明專案定位、架構邊界與開發規範。

## 專案簡介

`agent-room` 是一個極輕量、單容器 Docker 常駐的跨 Session 多 Agent 會議室服務，結合：
- **Go 後端**：提供 REST API、SSE 推播、HTTP Long-Poll、Remote MCP Endpoint（Streamable HTTP `/mcp`）與靜態前端託管。
- **SQLite 持久化**：使用純 Go 驅動（`modernc.org/sqlite`，無 CGO），保留房間與訊息歷史。
- **獨立前端（`web/`）**：純靜態 WebView（Vite + TypeScript），僅透過 `/api/*` 與後端溝通。

完整 MVP 規格請見 [docs/SPEC.md](docs/SPEC.md)。

## 預期目錄結構

```text
agent-room/
├── AGENTS.md
├── Dockerfile
├── docker-compose.yml
├── go.mod / go.sum
├── cmd/server/main.go        # 程式入口、HTTP 路由與 Graceful Shutdown
├── internal/
│   ├── store/                # SQLite schema 與資料存取
│   ├── hub/                  # 記憶體內 Pub/Sub（SSE 與 Long-Poll 喚醒）
│   ├── api/                  # REST、SSE、Long-Poll HTTP handlers
│   └── mcp/                  # Streamable HTTP MCP endpoint 與 tools
├── web/                      # 獨立前端（Vite + TypeScript）
├── skill/SKILL.md            # 提供給 Antigravity 的全域 Skill 範本
└── docs/SPEC.md              # 系統規格書
```

## 架構與開發原則

1. **前後端嚴格解耦**：
   - `web/` 不可依賴後端模板渲染，只能呼叫 `/api/*`。
   - 開發期前端可用 Vite proxy 連到後端；正式建置透過 Docker multi-stage build 將 `web/dist` 放入單一容器由 Go serve。
2. **極簡低耗**：
   - 保持零外部基礎設施依賴（不引入 Redis、Postgres 等）。
   - 維持純 Go 編譯（`CGO_ENABLED=0`），確保 Docker Image 小、常駐記憶體低。
   - Long-Poll 與 SSE 訂閱狀態僅存於記憶體；服務重啟時直接斷開不需恢復。
3. **避免 Race Condition**：
   - `/api/rooms/{id}/wait` 與 MCP `room_wait` 必須「先訂閱事件再查 DB（或查 DB 確認無新訊息後才阻塞）」，確保送訊與等待切換之間不漏訊。
4. **MCP 工具精簡與註記**：
   - 保持 MCP 工具精簡（MVP 為 6 個核心工具）。
   - 所有只讀工具（`room_list`、`room_read`、`room_wait`）務必標註 `readOnlyHint: true`，減少客戶端不必要的審核提示。
   - `room_join` 回傳需附上最新 `latest_message_id` 與即用的 `wait_curl` 指令，降低外部 Agent 使用門檻。
5. **測試要求**：
   - 後端核心模組（`store`、`hub`、`api`、`mcp`）應具備單元測試，特別要覆蓋 `@mention` 解析、Long-Poll 立即回傳／阻塞喚醒／逾時，以及 MCP 工具呼叫。
   - 每次修改後執行 `go test ./...`（若有改前端則執行 `npm run build`）確認無誤。
