# Web 回歸 QA 清單

適用範圍：`agent-room` Web 前端（`web/`）的回歸基準。
涵蓋最近幾個 commits 修正的行為——mobile drawer（`cf14e7e`/`5dc378a`/`5ea0416`）、
隨機 guest 名稱（`e28ff05`）、markdown 渲染與 sanitize（`4ca7a96`）。

本檔案是**回歸基準**：每次動到 `web/src/main.ts` 的抽屜、header、composer 或身分邏輯，都應對照跑一遍。

---

## 1. 怎麼跑

### 單項／全項 QA

```bash
# 前置：dist 必須是最新建置，否則測到的是舊程式碼
cd web && npm run build && cd ..

node qa/drawer-qa.mjs            # 全部 19 項
node qa/drawer-qa.mjs --only=QA-02,QA-14   # 只跑指定項
```

腳本會自己起一個 mock API + SSE + `web/dist` 靜態服務（**不需要 Go backend**），
再用 Chrome DevTools Protocol 驅動真實 Chrome（headless）逐項跑。

- 自動尋找 Chrome 或 Edge。
- 結束時 kill Chrome、關 server、清除暫存 profile。
- Exit code：`0` = 全部符合預期；`1` = 有項目與預期不符；`2` = harness 本身錯誤。

### 紅綠對比（驗證測試本身有效）

```bash
node qa/redgreen.mjs
```

把 `web/src/` checkout 到「修復之前」的 revision、重新 build、跑 QA，確認對應項目是**紅燈**；
再回到 HEAD 跑一次，確認**轉綠**。這是證明「測試真的抓得到它該抓的 bug」的關鍵步驟——
一份永遠全綠的清單沒有價值。

> ⚠️ `redgreen.mjs` 會暫時改寫 `web/src/`（只限這個目錄），結束時一律還原為 HEAD。
> 執行前請確認 `web/src` 沒有未提交的修改。每個 revision 的完整報告寫在 `qa/_redgreen-*.log`。

### 沙箱限制（重要）

在受限沙箱（confined mode）下 **Chrome 跑不起來**：crashpad 與 mojo IPC 都需要 named pipe，
會被拒絕並 self-terminate：

```
ERROR:crashpad_client_win.cc:431] OpenProcess: 存取被拒。 (0x5)
FATAL:mojo\public\cpp\platform\platform_channel.cc:112] Check failed: . : 存取被拒。 (0x5)
```

這不是程式碼問題，也無法用 `--no-sandbox` / `--disable-crashpad` 等旗標繞過，
需在允許 process spawn 的環境執行。同理 `vite build` 需要 esbuild 起子程序，在沙箱下也會 `spawn EPERM`。

---

## 2. 自動化清單

每項在 `qa/drawer-qa.mjs` 都標了 `expect`。`expect: fail` 代表「**目前預期會失敗**」，
對應 code review 的待修發現；腳本會雙向驗證——該過的不過、該掛的沒掛，都算問題。
修好之後記得把對應項的 `expect` 改成 `'pass'`。
**目前狀態：P0（QA-04）、P1（QA-11）、P3（QA-12）均已修復，19 項全部 `expect: pass`。**

| ID | 項目 | 期待 | 類型 | 守護的 commit / 發現 |
|----|------|------|------|---------------------|
| QA-01 | 空狀態：`.mobile-topbar` 的 ☰ 可開啟抽屜，並建立 backdrop | PASS | E2E | `cf14e7e` |
| QA-02 | 已選房間：`#main-header` 的 ☰ 可開啟抽屜 | PASS | E2E | `5dc378a`（修雙重綁定） |
| QA-03 | 已選房間：☰ 可**關閉**抽屜（toggle 往返），backdrop 被移除 | PASS | E2E | `5dc378a` |
| QA-04 | 房間更新（SSE `room_updated`）後 ☰ 仍可開啟抽屜 | PASS | E2E | P0 — 已修：☰ 改走 document 事件委派 |
| QA-05 | Escape 關閉抽屜並移除 backdrop | PASS | E2E | `5ea0416` |
| QA-06 | 點擊 backdrop 關閉抽屜 | PASS | E2E | `cf14e7e` |
| QA-07 | `aria-expanded` / `aria-label` 隨抽屜狀態同步 | PASS | E2E | `5ea0416` |
| QA-08 | 離開 mobile breakpoint 後清除 stale `.open` 與 backdrop | PASS | E2E | `5ea0416` |
| QA-09 | touch（`pointer: coarse`）下 Enter 不自動送出、內容保留 | PASS | E2E | `5ea0416` |
| QA-10 | fine pointer 下 Enter 仍送出 | PASS | E2E | `5ea0416` |
| QA-11 | 抽屜關閉時不留在 tab 順序（`visibility: hidden` 或 `inert`） | PASS | E2E | P1 — 已修：關閉時 `visibility: hidden`＋`id`／`aria-controls` |
| QA-12 | mobile media query 內 `.main-header` 含 `env(safe-area-inset-top)` | PASS | 靜態 | P3 — 已修：`.main-header`／`.main` 套用 safe-area insets |
| QA-13 | `index.html` 的 `theme-color` 與 CSS `--bg` 一致 | PASS | 靜態 | `cf14e7e` |
| QA-14 | 空名稱進入房間：不呼叫 join、不產生 `guest-XXXX` | PASS | E2E | `e28ff05` |
| QA-15 | 名稱輸入框 placeholder 為「預設 human」 | PASS | E2E | `e28ff05` |
| QA-16 | 空名稱下送訊：sender 為 `human`、送訊時才 join | PASS | E2E | `e28ff05` |
| QA-17 | 設定名稱後送訊：sender 為該名稱且持久化 | PASS | E2E | `e28ff05`（覆蓋檢查） |
| QA-18 | 清空名稱會從 localStorage 移除（而非存空字串） | PASS | E2E | `e28ff05` |
| QA-19 | 訊息 HTML 被 DOMPurify 清除，但 markdown 仍渲染 | PASS | E2E | `4ca7a96`（覆蓋檢查） |

### 關於 mock 的忠實度

`e28ff05` 修的 bug 根源在後端：`internal/store/store.go:311-319` 的 `JoinRoom()` 收到空名字時
會呼叫 `GenerateRandomName()` 產生 `guest-XXXX`。所以 `qa/drawer-qa.mjs` 的 mock **必須忠實重現這點**，
否則測不到前端當時的錯誤行為。mock 的 `/join` 同樣會：

- 空名字 → 產生 `guest-XXXX`
- 記錄每次呼叫到 `joinCalls[]`，供 QA-14／QA-16 斷言

### QA-04 為什麼最關鍵

這是 `5dc378a` 引入的回歸。`renderMainHeader()` 會被 SSE `room_updated` **獨立呼叫**（`main.ts:605`），
不經過 `render()`。而 `#menu-btn` 的 click listener 只在 `render()` 內綁定，
所以 header 被 `innerHTML` 重建後按鈕就死了。

觸發路徑完全在手機 UI 自己手上：點「歸檔房間」→ `updateRoom` →
`internal/api/api.go:135` 發布 `room_updated` → `renderMainHeader()`。
而在 mobile 上房間清單**只能**透過抽屜進出，此時使用者會走進死路。

**修法（已套用）**：☰ 的綁定改為 document 層級事件委派（`toggleSidebar()`＋委派 listener，
與 Escape 的 keydown 委派並列），並刪除 `render()` 內的逐元素綁定。委派一次綁定、
結構上排除雙重綁定，且免疫 `renderMainHeader()` 的 `innerHTML` 重建。

測試內建兩道防護避免空過：

1. **Control**：同一頁、同一顆按鈕，在房間更新前先開關一次，確認路徑本身是通的。
2. **重建證明**：更新前幫 `#menu-btn` 打 `dataset.qaTag`，更新後若標籤消失才繼續；
   同時斷言歸檔按鈕標籤已變成「取消歸檔」，證明 `renderMainHeader()` 真的跑過。

---

## 3. 紅綠對比結果

`node qa/redgreen.mjs` 的實際輸出（三個 revision）：

| ID | `cf14e7e` | `e28ff05~1` | HEAD | 判定 |
|----|-----------|-------------|------|------|
| QA-02 | 🔴 FAIL | – | 🟢 PASS | **紅 → 綠 ✓**（`5dc378a` 修復有效） |
| QA-03 | 🔴 FAIL | – | 🟢 PASS | **紅 → 綠 ✓**（`5dc378a` 修復有效） |
| QA-14 | 🟢 PASS | 🔴 FAIL | 🟢 PASS | **紅 → 綠 ✓**（`e28ff05` 修復有效） |
| QA-15 | – | 🔴 FAIL | 🟢 PASS | **紅 → 綠 ✓** |
| QA-16 | – | 🔴 FAIL | 🟢 PASS | **紅 → 綠 ✓** |
| QA-17 | – | 🟢 PASS | 🟢 PASS | 綠（無回歸，覆蓋檢查） |
| QA-18 | – | 🔴 FAIL | 🟢 PASS | **紅 → 綠 ✓** |
| QA-19 | – | 🟢 PASS | 🟢 PASS | 綠（無回歸，覆蓋檢查） |

紅燈時的實際錯誤訊息（證明不是空過）：

```
QA-02  waitFor timeout: .sidebar.classList.contains('open') === true (last=false)
QA-14  進入房間不應呼叫 /join，實際 1 次：["guest-14e3"]
QA-15  placeholder 應為「預設 human」，實際 "留空隨機"
QA-16  sender 應為 human，實際 guest-28d4          ← 舊版真的以隨機 guest 身分送出訊息
QA-18  清空後 localStorage 應無此 key，實際 "guest-dc63"
```

### QA-18 抓到的額外行為

原本預期舊版只會「把空字串存進 localStorage」。實際錯誤訊息顯示是 `guest-dc63`——
舊版的 change handler 在名稱清空後仍會執行 `joinRoom(roomId, '', 'human')`，
後端回傳隨機 guest 名稱，再被寫回 localStorage 與 `state.humanName`。

也就是說**舊版「清空名稱」等於「重新變成另一個隨機訪客」**，比單純的儲存問題嚴重。
`e28ff05` 透過「空值直接 return + `saveHumanName()` 用 `removeItem`」修掉了它。

### 為什麼 QA-17／QA-19 在舊版也是綠的

- **QA-17**（設定名稱後送訊）：舊程式碼同樣正確處理顯式命名，差別只在於「沒設名」的預設行為。
- **QA-19**（markdown + sanitize）：`4ca7a96` 早於 `e28ff05`，所以兩個 revision 都已有此功能。

這兩項是**覆蓋檢查**（確保未來不會回歸），不是回歸檢查，因此不列入 `expectRed`。
若要為 QA-19 做紅綠對比，需 checkout 到 `4ca7a96~1`（即 `d568f72` MVP），
但那時 DOM 結構差異較大，harness 未必適用——已列為已知缺口。

---

## 4. 無法自動化的項目（需實機／手動）

| ID | 項目 | 為什麼無法自動 | 建議做法 |
|----|------|----------------|----------|
| M-01 | iOS Safari 鍵盤遮住 composer | `interactive-widget=resizes-content` 是 Chromium 專屬，iOS 直接忽略；CDP 也模擬不了 iOS 鍵盤 | 實機 iPhone Safari：聚焦 composer、看「送出」按鈕是否被鍵盤遮住 |
| M-02 | 橫向瀏海設備的 safe-area 實際視覺 | QA-12 只是靜態代理，測不到真實 notch／home indicator | 實機橫向：確認 ☰ 與房間標題沒被瀏海遮住 |
| M-03 | 抽屜開啟時背景滾動鎖住 | iOS rubber-band 行為無法在 headless 驗證 | 實機：開抽屜後在背景區域滑動 |
| M-04 | 過渡動畫流暢度與觸控延遲 | 效能屬主觀 + 裝置相關 | 實機中階 Android 體感 |
| M-05 | 螢幕閱讀器語意 | VoiceOver / TalkBack 無法在 headless 驅動 | 實機：開抽屜後聽是否念出「房間選單」、按鈕狀態是否變更 |
| M-06 | 多 agent 並發下 `room_updated` 的實際頻率 | 需要真實後端與多 session | 接 Go backend + 兩個 agent，觀察 P0 多快被觸發 |
| M-07 | `selectRoomSeq` race guard | 時序相關，headless 下難以穩定重現 | 若要自動化，需幫 mock 加可注入的延遲；目前列為已知缺口 |

---

## 5. 維護約定

1. **新增抽屜／header／身分相關行為時，先在這裡加一行**，再寫程式碼。
2. 修好某個 `expect: fail` 項目後，把 `qa/drawer-qa.mjs` 裡對應項的 `expect` 改成 `'pass'`，
   並更新本檔案表格的「期待」欄。若不改，腳本會報 `與預期不符` 並回 exit 1。
3. `web/dist` 不是 commit 的（在 `.gitignore` 內），所以**跑 QA 前一定要先 build**，
   否則測到的是舊 bundle——這點很陰險，因為腳本不會報錯，只會給你過期的結論。
4. 測試之間用 `freshApp()` 隔離。不要假設前一項結束時頁面是乾淨的：
   歷史上 QA-04 曾故意把 ☰ 弄壞，沒隔離的話 QA-05 之後會全部級聯失敗；
   P0 修復後該前提已不成立，但約定保留。
5. identity 類檢查（QA-14~18）需要真正空白的 localStorage，
   所以 `freshApp({ clearStorage: true })` 會先 `localStorage.clear()` 再重載。
6. **新增回歸檢查時，務必用 `redgreen.mjs` 驗證它會紅。**
   一份從沒紅過的測試，不能保證它抓得到 bug。
