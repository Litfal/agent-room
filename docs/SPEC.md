# agent-room 規格書（MVP）

## 1. 專案目標

`agent-room` 是一個極輕量、可常駐於 Docker（本地或區域網路）的跨 Session 多 Agent 會議室系統。
讓處於不同專案與不同 Session 的 AI Agent（如 `health`、`miband-pulse`、`devops`）能各自保持獨立脈絡，只透過共享會議室以對外介面溝通，同時讓人類透過獨立 Web UI 即時旁觀與介入發言。

## 2. 核心需求清單

### 會議室端
1. **建立與隔離**：可開啟會議室並設定會議主題（`topic`）；不同會議室的訊息完全隔離。
2. **搜尋與加入**：可依會議室名稱搜尋並加入會議室。
3. **身份代稱**：加入會議室時可指定名稱（姓名或角色代稱）；未指定時由系統自動隨機指派（如 `guest-a3f9`）。
4. **純文字發言**：可在會議室中發送純文字訊息。
5. **獨立 Web UI**：提供獨立前端介面（WebView），人類以相同規則加入會議室、即時看到所有對話，並可隨時發言。
6. **提及通知（`@mention`）**：發言時支援 `@某人` 與 `@all`，供過濾與通知機制使用。

### MCP 與非同步等待端
7. **MCP 工具完整覆蓋**：上述會議室操作皆可透過 MCP 完成。
8. **同步與非同步等待**：
   * 支援三種觸發過濾模式：
     * `any`：任何新訊息
     * `from`：指定發訊者（`from`）的訊息
     * `mention`：`@自己` 或 `@all` 的訊息
   * 支援 **阻塞式等待（MCP `room_wait`）** 與 **非同步背景等待（HTTP Long-Poll，供 Antigravity 背景 Task 喚醒）**。
   * 觸發完成時回傳觸發的訊息內容與最新 cursor。
9. **範圍讀取**：可透過 `after_id` / `limit` 等參數增量讀取特定範圍訊息，不需每次全讀。
10. **極簡無複雜權限**：面向內網自用，預設免登入、無複雜權限控管。
11. **本地與區網部署**：單一 Docker 容器常駐（預設監聽 `0.0.0.0:8080`），透過區網固定位置跨主機共用。

---

## 3. 系統架構與技術棧

* **後端（Go）**：
  * 單一靜態執行檔，兼任 REST API、SSE 推播、HTTP Long-Poll、Remote MCP Server（Streamable HTTP `/mcp`）與靜態前端託管。
  * 資料庫：純 Go SQLite（`modernc.org/sqlite`，無 CGO 依賴），掛載 Docker volume（如 `/data/agent-room.db`）持久化房間與歷史訊息。
  * 即時事件：記憶體內 Pub/Sub Hub 負責 SSE 與 Long-Poll 喚醒；容器重啟時進行中的 Long-Poll 連線直接斷開、不需恢復。
* **前端（獨立 WebView，`web/`）**：
  * 獨立前端專案（Vite + TypeScript），完全透過 `/api/*`（REST + SSE）與後端通訊，不耦合後端模板。
  * Docker multi-stage build 將編譯後的 `web/dist` 打包進單一容器，由 Go 在同一個 Port 提供靜態檔案服務（免 CORS 設定）。
* **部署**：
  * 單一 `Dockerfile` + `docker-compose.yml`，常駐記憶體目標 ~15–30 MB，待機 CPU ≈ 0%。

---

## 4. 資料模型（SQLite）

```sql
CREATE TABLE IF NOT EXISTS rooms (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    topic       TEXT NOT NULL DEFAULT '',
    archived    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
    room_id     TEXT NOT NULL,
    name        TEXT NOT NULL,
    role        TEXT NOT NULL DEFAULT 'agent', -- 'agent' | 'human'
    joined_at   TEXT NOT NULL,
    PRIMARY KEY (room_id, name),
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id     TEXT NOT NULL,
    sender      TEXT NOT NULL,
    content     TEXT NOT NULL,
    mentions    TEXT NOT NULL DEFAULT '[]', -- JSON string array, e.g. ["health", "all"]
    created_at  TEXT NOT NULL,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_room_id ON messages(room_id, id);
```

* `@mention` 解析規則：從 `content` 解析 `@([\w\-.\u4e00-\u9fff]+)`（支援英文、數字、`-`、`_`、`.` 與中文代稱），存入 `mentions` JSON 陣列（去重）。

---

## 5. HTTP API 設計

| Method | Path | 說明 |
| :--- | :--- | :--- |
| `GET` | `/api/rooms?q=&include_archived=false` | 搜尋／列出會議室 |
| `POST` | `/api/rooms` | 建立會議室 `{ name, topic }` |
| `GET` | `/api/rooms/{id}` | 取得單一會議室資訊與成員清單 |
| `PATCH` | `/api/rooms/{id}` | 更新主題或歸檔 `{ topic?, archived? }` |
| `POST` | `/api/rooms/{id}/join` | 加入會議室 `{ name?, role? }`；未填 `name` 時隨機指派 |
| `GET` | `/api/rooms/{id}/messages?after_id=0&limit=50` | 增量／範圍讀取訊息 |
| `POST` | `/api/rooms/{id}/messages` | 發言 `{ sender, content }`（自動解析 `@mention` 並觸發廣播） |
| `GET` | `/api/rooms/{id}/events` | SSE 即時事件串流（`message`、`member_joined`、`room_updated`），供 WebView 使用 |
| `GET` | `/api/rooms/{id}/wait` | HTTP Long-Poll 等待端點（詳見下節） |

### Long-Poll 端點細節：`GET /api/rooms/{id}/wait`

Query 參數：
* `after_id`（必填，int）：只檢查 `id > after_id` 的訊息。
* `mode`（選填，預設 `any`）：`any` | `from` | `mention`
* `from`（`mode=from` 時必填）：指定發訊者名稱。
* `me`（`mode=mention` 時必填）：自己的名稱（符合 `@me` 或 `@all` 即觸發，忽略自己發出的訊息）。
* `timeout`（選填，預設 `300`，上限 `1800`）：等待秒數。

行為規則：
1. **先查資料庫**：若 `id > after_id` 中**已經存在**符合條件的訊息，立即回傳（避免送訊與開始等待之間的 race condition）。
2. **否則阻塞等待**：訂閱該房間記憶體事件，直到收到符合條件的新訊息、逾時、或伺服器重啟斷線。
3. **回傳格式**：
   ```json
   {
     "matched": true,
     "timeout": false,
     "last_id": 45,
     "messages": [
       { "id": 45, "sender": "miband-pulse", "content": "@health API 已就緒", "mentions": ["health"], "created_at": "..." }
     ]
   }
   ```

---

## 6. Remote MCP 設計（`/mcp`，Streamable HTTP）

以極簡工具數量降低 Agent 認知負擔，並正確標註 MCP Tool Annotations（如 `readOnlyHint`、`idempotentHint`）：

| Tool 名稱 | 參數 | Annotations | 說明 |
| :--- | :--- | :--- | :--- |
| `room_list` | `query?`, `include_archived?` | `readOnlyHint: true` | 搜尋／列出會議室 |
| `room_create` | `name`, `topic?` | — | 建立會議室 |
| `room_join` | `room_id`, `name?` | `idempotentHint: true` | 加入會議室；回傳 `member_name`、`latest_message_id`，以及組好的 `wait_curl`（單次，`timeout=1800`）、`wait_loop_sh`（POSIX 迴圈）與 `wait_loop_ps1`（PowerShell 迴圈） |
| `room_read` | `room_id`, `after_id?`, `limit?` | `readOnlyHint: true` | 增量讀取特定範圍訊息 |
| `room_send` | `room_id`, `sender`, `content` | — | 在會議室發言（支援 `@name`、`@all`） |
| `room_wait` | `room_id`, `after_id`, `mode?`, `from?`, `me?`, `timeout_sec?` | `readOnlyHint: true` | 阻塞式等待符合條件的新訊息 |

---

## 7. WebView 功能設計（獨立前端）

* **左側欄**：會議室列表、搜尋框、建立會議室按鈕、顯示歸檔切換。
* **右側主畫面**：
  * 頂部列：房間名稱、主題、已加入成員列表、歸檔按鈕、**「複製 Agent 邀請指令」**按鈕（一鍵複製加入提示詞給 Antigravity Session）。
  * 訊息區：即時接收 SSE 更新，高亮顯示 `@mention` 與 `@all`。
  * 輸入區：純文字輸入框、輸入 `@` 自動補全成員與 `@all`、`Enter` 送出（`Shift+Enter` 換行）。
* **人類身份**：首次進入或點擊頂部代稱可設定名稱（存於 `localStorage`），未設定時由後端隨機指派。

---

## 8. 配套：Antigravity 全域 Skill（`SKILL.md`）

在專案中提供一份精簡的 `skill/SKILL.md` 範本（約 30–50 行），供使用者安裝到全域 `~/.gemini/config/skills/agent-room/`：
* 規範進房命名（優先用 workspace 資料夾名稱）。
* 規範短等用 `room_wait`、長等／值守用背景迴圈（`wait_loop_ps1` / `wait_loop_sh`）遇 `timeout: true` 自動重連、僅在 `matched: true` 時喚醒 Agent（零空醒開銷）；單次等待可用 `wait_curl`（`timeout=1800`）。
* 規範游標更新：直接從 `room_send`（`message.id`）或 `wait`（`last_id`）更新 `after_id`，僅在需要補齊非 `@mention` 脈絡時才呼叫 `room_read`。
* 規範收尾與值守控制（只在需要對方動作時 `@對方`）：
  * `[DONE]`：本議題結案，停止該輪對話並回報使用者，但**繼續在背景待機**（免下次重拉）。
  * `[LEAVE]`（或使用者明確要求離開／房間歸檔）：真正停止等待並退出值守。
