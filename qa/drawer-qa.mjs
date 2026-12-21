#!/usr/bin/env node
/**
 * agent-room — 行動版抽屜側邊欄 自動 QA
 *
 * 用法：  node qa/drawer-qa.mjs
 * 前置：  web/dist 需為最新建置（cd web && npm run build）
 *
 * 做法：
 *   1. 起一個 mock API + SSE + web/dist 靜態服務（不需 Go backend）
 *   2. 用 Chrome DevTools Protocol 驅動真實 Chrome（headless）
 *   3. 逐項跑 docs/QA-web-regression.md 的清單並輸出報告
 *
 * 每項檢查都標記 expect: 'pass' | 'fail'。
 * 'fail' 代表「目前預期會失敗」，對應 code review 的待修發現；
 * 腳本會雙向驗證：該過的不過、該掛的沒掛，都算問題。
 */

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, sep } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DIST = join(ROOT, 'web', 'dist');
const HTTP_PORT = 8791;
const CDP_PORT = 9333;
const BASE = `http://127.0.0.1:${HTTP_PORT}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Mock backend
// ---------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

let room = {
  id: 'qa-room',
  name: 'QA 抽屜測試房',
  topic: 'drawer 回歸測試',
  archived: false,
  created_at: '2026-12-21T10:00:00Z',
};
let members = [{ room_id: 'qa-room', name: 'qa-agent', role: 'agent', joined_at: '2026-12-21T10:00:01Z' }];
let messages = [
  { id: 1, room_id: 'qa-room', sender: 'qa-agent', content: '你好，這是 QA 種子訊息', mentions: [], created_at: '2026-12-21T10:00:02Z' },
];
let nextMsgId = 2;
const sentMessages = [];
const joinCalls = [];
const sseClients = new Map();

// 忠實重現 internal/store/store.go GenerateRandomName()：空名字會得到 guest-XXXX
function generateGuestName() {
  return 'guest-' + Math.random().toString(16).slice(2, 6);
}

function resetServerState() {
  room = { ...room, archived: false, topic: 'drawer 回歸測試' };
  members = [{ room_id: 'qa-room', name: 'qa-agent', role: 'agent', joined_at: '2026-12-21T10:00:01Z' }];
  messages = [
    { id: 1, room_id: 'qa-room', sender: 'qa-agent', content: '你好，這是 QA 種子訊息', mentions: [], created_at: '2026-12-21T10:00:02Z' },
  ];
  nextMsgId = 2;
  sentMessages.length = 0;
  joinCalls.length = 0;
}

function pushEvent(roomId, type, data) {
  const set = sseClients.get(roomId);
  if (!set) return 0;
  const frame = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  let n = 0;
  for (const res of set) {
    try {
      res.write(frame);
      n++;
    } catch {
      /* client gone */
    }
  }
  return n;
}

function sendJSON(res, code, body) {
  const text = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Access-Control-Allow-Origin': '*',
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
  });
}

const SETUP_INFO = {
  base_url: BASE,
  mcp_url: `${BASE}/mcp`,
  plugin_name: 'agent-room',
  install_ps1_url: `${BASE}/install.ps1`,
  install_sh_url: `${BASE}/install.sh`,
  plugin_zip_url: `${BASE}/plugin.zip`,
  skill_url: `${BASE}/SKILL.md`,
  powershell_cmd: 'qa',
  bash_cmd: 'qa',
  mcp_config: { mcpServers: { 'agent-room': { url: `${BASE}/mcp` } } },
  codex_install_ps1_url: `${BASE}/codex.ps1`,
  codex_install_sh_url: `${BASE}/codex.sh`,
  codex_powershell_cmd: 'qa',
  codex_cli_cmd: 'qa',
  codex_mcp_toml: 'qa',
  dsh_patch_url: `${BASE}/patch`,
  dsh_mcp_yaml: 'qa',
  dsh_agent_prompt: 'qa',
};

async function handleAPI(req, res, pathname) {
  // SSE — must mirror internal/api/api.go handleEvents framing
  const ev = pathname.match(/^\/api\/rooms\/([^/]+)\/events$/);
  if (ev && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    const roomId = decodeURIComponent(ev[1]);
    if (!sseClients.has(roomId)) sseClients.set(roomId, new Set());
    sseClients.get(roomId).add(res);
    req.on('close', () => sseClients.get(roomId)?.delete(res));
    return true;
  }

  if (pathname === '/api/rooms' && req.method === 'GET') {
    sendJSON(res, 200, { rooms: [room] });
    return true;
  }
  if (pathname === '/api/rooms' && req.method === 'POST') {
    const body = await readBody(req);
    room = { ...room, name: body.name || room.name, topic: body.topic || '' };
    sendJSON(res, 200, { room });
    return true;
  }

  const roomPath = pathname.match(/^\/api\/rooms\/([^/]+)$/);
  if (roomPath) {
    if (req.method === 'GET') {
      sendJSON(res, 200, { room, members });
      return true;
    }
    if (req.method === 'PATCH') {
      const body = await readBody(req);
      if (typeof body.archived === 'boolean') room = { ...room, archived: body.archived };
      if (typeof body.topic === 'string') room = { ...room, topic: body.topic };
      pushEvent(room.id, 'room_updated', room);
      sendJSON(res, 200, { room });
      return true;
    }
  }

  const joinPath = pathname.match(/^\/api\/rooms\/([^/]+)\/join$/);
  if (joinPath && req.method === 'POST') {
    const body = await readBody(req);
    // 忠實重現 internal/store/store.go:311-319 JoinRoom()：空名字會生成隨機 guest 名稱
    const name = (body.name ?? '').trim() || generateGuestName();
    joinCalls.push(name);
    let member = members.find((m) => m.name === name);
    if (!member) {
      member = { room_id: room.id, name, role: body.role || 'human', joined_at: new Date().toISOString() };
      members.push(member);
      pushEvent(room.id, 'member_joined', member);
    }
    sendJSON(res, 200, { member, latest_message_id: messages.at(-1)?.id ?? 0 });
    return true;
  }

  const msgPath = pathname.match(/^\/api\/rooms\/([^/]+)\/messages$/);
  if (msgPath) {
    if (req.method === 'GET') {
      sendJSON(res, 200, { messages });
      return true;
    }
    if (req.method === 'POST') {
      const body = await readBody(req);
      const msg = {
        id: nextMsgId++,
        room_id: room.id,
        sender: body.sender || 'human',
        content: body.content || '',
        mentions: [],
        created_at: new Date().toISOString(),
      };
      messages.push(msg);
      sentMessages.push(msg);
      pushEvent(room.id, 'message', msg);
      sendJSON(res, 200, { message: msg });
      return true;
    }
  }

  if (pathname === '/api/setup/info') {
    sendJSON(res, 200, SETUP_INFO);
    return true;
  }

  return false;
}

async function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const filePath = join(DIST, rel);
  if (!filePath.startsWith(DIST + sep)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  try {
    const buf = await readFile(filePath);
    const ext = filePath.slice(filePath.lastIndexOf('.'));
    res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream' });
    res.end(buf);
  } catch {
    // SPA fallback
    try {
      const buf = await readFile(join(DIST, 'index.html'));
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      res.end(buf);
    } catch {
      res.writeHead(404).end('not found');
    }
  }
}

// ---------------------------------------------------------------------------
// Minimal CDP client (Node 22+ built-in WebSocket, no dependencies)
// ---------------------------------------------------------------------------

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message}`));
        else resolve(msg.result);
      }
    });
  }

  static async connect() {
    // /json/version 給的是 browser endpoint（不認 Page.* domain），
    // 需要的是 page target 的 webSocketDebuggerUrl。
    await waitForHTTP(`http://127.0.0.1:${CDP_PORT}/json/version`, 15000);
    let target;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const list = await res.json();
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (target) break;
      await sleep(150);
    }
    if (!target) throw new Error('CDP: 找不到 page target');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    return new CDP(ws);
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(`evaluate threw: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`);
    }
    return r.result.value;
  }
}

async function waitForHTTP(url, timeoutMs) {
  const t0 = Date.now();
  let lastErr;
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (e) {
      lastErr = e;
    }
    await sleep(120);
  }
  throw new Error(`waitForHTTP failed: ${lastErr?.message ?? url}`);
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 860 };

let cdp;
const results = [];

// --only=QA-02,QA-14 可只跑指定項目；紅綠對比時用來避免無關項的噪音
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const only = onlyArg
  ? onlyArg
      .slice('--only='.length)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  : null;

function shouldRun(id) {
  return !only || only.includes(id);
}

// 被 filter 掉的項目，其前置 setup 也要跳過（否則白花時間 reload）
async function setupFor(id, fn) {
  if (shouldRun(id)) await fn();
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function waitFor(expression, { timeout = 6000, interval = 60 } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try {
      last = await cdp.evaluate(expression);
      if (last) return true;
    } catch {
      /* page may be navigating */
    }
    await sleep(interval);
  }
  throw new Error(`waitFor timeout: ${expression} (last=${JSON.stringify(last)})`);
}

async function setViewport(vp) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: 1,
    mobile: vp.width <= 768,
  });
  await sleep(120);
}

async function setTouch(enabled) {
  // 關閉時不可傳 maxTouchPoints: 0，Chrome 會回 "Touch points must be greater than 0"
  await cdp.send('Emulation.setTouchEmulationEnabled', enabled ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await sleep(80);
}

async function boot() {
  await cdp.send('Page.navigate', { url: `${BASE}/` });
  await waitFor(`document.querySelector('#room-list .room-item') !== null`, { timeout: 10000 });
}

async function click(selector) {
  const ok = await cdp.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
  assert(ok, `click: 找不到 ${selector}`);
  await sleep(80);
}

async function waitUntil(pred, timeout = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (pred()) return true;
    await sleep(60);
  }
  return false;
}

// 用「送出」按鈕送訊：跨所有 revision 都成立，不依賴 Enter 閘門的差異
async function sendFromComposer(text) {
  const before = sentMessages.length;
  await cdp.evaluate(`(() => {
    const ta = document.getElementById('composer-input');
    if (!ta) throw new Error('composer 不存在');
    ta.value = ${JSON.stringify(text)};
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click('#send-btn');
  const ok = await waitUntil(() => sentMessages.length > before, 6000);
  assert(ok, `sendFromComposer: 訊息未送出（sentMessages 停在 ${sentMessages.length}）`);
}

// 直接打 mock API 送訊息，讓 SSE 推給頁面渲染（用於檢查 markdown / sanitize）
async function postMessageToRoom(content, sender = 'qa-agent') {
  const res = await fetch(`${BASE}/api/rooms/qa-room/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sender, content }),
  });
  if (!res.ok) throw new Error(`postMessageToRoom failed: HTTP ${res.status}`);
}

async function setHumanName(name) {
  await cdp.evaluate(`(() => {
    const inp = document.getElementById('human-name-input');
    if (!inp) throw new Error('human-name-input 不存在');
    inp.value = ${JSON.stringify(name)};
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(350); // change handler 會 await joinRoom
}

const drawerOpen = `document.querySelector('.sidebar')?.classList.contains('open') === true`;
const backdropExists = `document.getElementById('sidebar-backdrop') !== null`;

// 每項檢查都從乾淨狀態開始，避免前一項的副作用級聯影響後續判定。
// （歷史上 QA-04 會故意把 ☰ 弄壞；P0 修復後 isolation 仍是所有項目的預設約定。）
async function freshApp({ selectRoom = false, clearStorage = false } = {}) {
  resetServerState();
  await setViewport(MOBILE);
  await setTouch(true);
  await boot();
  if (clearStorage) {
    // identity 類檢查需要真正空白的 localStorage，否則前一項殘留的名稱會污染判定
    await cdp.evaluate('localStorage.clear()');
    await boot();
  }
  if (selectRoom) {
    await click('.room-item');
    // 不要用 #main-header #menu-btn 當信號 —— drawer 是 cf14e7e 才有的，
    // 在更早的 revision 上它永遠不會出現，會讓整個 harness 崩掉。
    // #composer-input 出現在「已選房間」分支，且與 header 同屬一次同步 render()，
    // 所以等它就等於等整個房間視圖渲染完成。
    await waitFor(`document.getElementById('composer-input') !== null`, { timeout: 5000 });
  }
}

async function check(id, title, expect, fn) {
  if (!shouldRun(id)) {
    results.push({ id, title, expect, status: 'SKIP', detail: 'filtered out', verdict: 'skipped' });
    return;
  }
  let outcome;
  try {
    const detail = await fn();
    outcome = { id, title, expect, status: 'PASS', detail: detail ?? '' };
  } catch (e) {
    outcome = { id, title, expect, status: 'FAIL', detail: e.message };
  }
  const expectedStatus = expect === 'pass' ? 'PASS' : 'FAIL';
  outcome.verdict = outcome.status === expectedStatus ? 'as-expected' : 'UNEXPECTED';
  results.push(outcome);
  return outcome;
}

// ---------------------------------------------------------------------------
// Checklist
// ---------------------------------------------------------------------------

async function runChecklist() {
  // --- QA-01 空狀態 ---
  await setupFor('QA-01', () => freshApp());

  await check('QA-01', '空狀態：mobile-topbar 的 ☰ 可開啟抽屜', 'pass', async () => {
    assert((await cdp.evaluate(`document.querySelector('.mobile-topbar #menu-btn') !== null`)), '空狀態應有 .mobile-topbar #menu-btn');
    await click('.mobile-topbar #menu-btn');
    await waitFor(drawerOpen, { timeout: 2000 });
    assert(await cdp.evaluate(backdropExists), '抽屜開啟時應建立 #sidebar-backdrop');
    return '抽屜已開啟，backdrop 存在';
  });

  // --- QA-02 已選房間 ---
  await setupFor('QA-02', () => freshApp({ selectRoom: true }));
  await check('QA-02', '已選房間：main-header 的 ☰ 可開啟抽屜（cf14e7e 原 bug）', 'pass', async () => {
    await click('#main-header #menu-btn');
    await waitFor(drawerOpen, { timeout: 2000 });
    return '抽屜已開啟';
  });

  // --- QA-03 toggle 往返 ---
  await setupFor('QA-03', () => freshApp({ selectRoom: true }));
  await check('QA-03', '已選房間：☰ 可關閉抽屜（雙重綁定回歸）', 'pass', async () => {
    await click('#main-header #menu-btn');
    await waitFor(drawerOpen, { timeout: 2000 });
    await click('#main-header #menu-btn');
    await waitFor(`!${drawerOpen}`, { timeout: 2000 });
    assert(!(await cdp.evaluate(backdropExists)), '關閉後 backdrop 應被移除');
    return '抽屜已關閉，backdrop 已移除';
  });

  // --- QA-04 P0 核心回歸 ---
  await setupFor('QA-04', () => freshApp({ selectRoom: true }));
  await check('QA-04', '房間更新（SSE room_updated）後 ☰ 仍可開啟抽屜', 'pass', async () => {
    // control：同一頁、同一顆按鈕，在房間更新前應正常運作
    await click('#main-header #menu-btn');
    await waitFor(drawerOpen, { timeout: 2000 });
    await click('#main-header #menu-btn');
    await waitFor(`!${drawerOpen}`, { timeout: 2000 });
    // 標記目前按鈕，用來證明後續 innerHTML 真的重建了它
    await cdp.evaluate(`(() => { const b = document.getElementById('menu-btn'); if (b) b.dataset.qaTag = 'before'; })()`);
    await click('#archive-btn');
    // 前置條件：確認 renderMainHeader() 真的跑過（標籤變為「取消歸檔」）
    await waitFor(`document.getElementById('archive-btn')?.textContent?.trim() === '取消歸檔'`, { timeout: 5000 });
    const rebuilt = await cdp.evaluate(`document.getElementById('menu-btn')?.dataset.qaTag !== 'before'`);
    assert(rebuilt, '前置條件失敗：#menu-btn 未被重建，本項測試無效');
    await click('#main-header #menu-btn');
    let opened = false;
    try {
      await waitFor(drawerOpen, { timeout: 1500 });
      opened = true;
    } catch {
      opened = false;
    }
    assert(opened, '房間更新後 ☰ 無法開啟抽屜 — listener 在 renderMainHeader() 重建 header 時遺失');
    return '抽屜正常開啟';
  });

  // --- QA-05 Escape ---
  await setupFor('QA-05', () => freshApp({ selectRoom: true }));
  await check('QA-05', 'Escape 關閉抽屜並移除 backdrop', 'pass', async () => {
    await click('#main-header #menu-btn');
    await waitFor(drawerOpen, { timeout: 2000 });
    await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await waitFor(`!${drawerOpen}`, { timeout: 2000 });
    assert(!(await cdp.evaluate(backdropExists)), '關閉後 backdrop 應被移除');
    return 'Escape 生效';
  });

  // --- QA-06 backdrop 點擊 ---
  await setupFor('QA-06', () => freshApp({ selectRoom: true }));
  await check('QA-06', '點擊 backdrop 關閉抽屜', 'pass', async () => {
    await click('#main-header #menu-btn');
    await waitFor(drawerOpen, { timeout: 2000 });
    await click('#sidebar-backdrop');
    await waitFor(`!${drawerOpen}`, { timeout: 2000 });
    return 'backdrop 點擊生效';
  });

  // --- QA-07 aria 同步 ---
  await setupFor('QA-07', () => freshApp({ selectRoom: true }));
  await check('QA-07', 'aria-expanded / aria-label 隨抽屜狀態同步', 'pass', async () => {
    const readAria = `(() => { const b = document.querySelector('.menu-btn'); return { exp: b?.getAttribute('aria-expanded'), label: b?.getAttribute('aria-label') }; })()`;
    await click('#main-header #menu-btn');
    await waitFor(drawerOpen, { timeout: 2000 });
    let a = await cdp.evaluate(readAria);
    assert(a.exp === 'true', `開啟後 aria-expanded 應為 true，實際 ${a.exp}`);
    assert(a.label === '關閉房間選單', `開啟後 aria-label 應為「關閉房間選單」，實際 ${a.label}`);
    await click('#main-header #menu-btn');
    await waitFor(`!${drawerOpen}`, { timeout: 2000 });
    a = await cdp.evaluate(readAria);
    assert(a.exp === 'false', `關閉後 aria-expanded 應為 false，實際 ${a.exp}`);
    assert(a.label === '開啟房間選單', `關閉後 aria-label 應為「開啟房間選單」，實際 ${a.label}`);
    return 'aria 狀態同步正確';
  });

  // --- QA-08 離開 breakpoint 清理 ---
  await setupFor('QA-08', () => freshApp({ selectRoom: true }));
  await check('QA-08', '離開 mobile breakpoint 後清除 stale 抽屜狀態', 'pass', async () => {
    await click('#main-header #menu-btn');
    await waitFor(drawerOpen, { timeout: 2000 });
    assert(await cdp.evaluate(backdropExists), '前置：抽屜應已開啟');
    await setViewport(DESKTOP);
    await waitFor(`!${drawerOpen} && !${backdropExists}`, { timeout: 3000 });
    return 'breakpoint 變更後 .open 與 backdrop 已清除';
  });

  // --- QA-09 / QA-10 Enter 閘門 ---
  await setupFor('QA-09', () => freshApp({ selectRoom: true }));

  const typeAndEnter = async (text) => {
    await cdp.evaluate(`(() => {
      const ta = document.getElementById('composer-input');
      ta.value = ${JSON.stringify(text)};
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: false, bubbles: true, cancelable: true }));
    })()`);
  };

  await check('QA-09', 'touch（pointer:coarse）下 Enter 不自動送出', 'pass', async () => {
    await setTouch(true);
    const coarse = await cdp.evaluate(`window.matchMedia('(pointer: coarse)').matches`);
    if (!coarse) throw new Error('環境限制：Chrome touch emulation 未讓 (pointer: coarse) 成立，本項需 manual');
    const before = sentMessages.length;
    await typeAndEnter('touch enter test');
    await sleep(400);
    assert(sentMessages.length === before, `Enter 不應送出訊息，但 sentMessages 從 ${before} 變為 ${sentMessages.length}`);
    const kept = await cdp.evaluate(`document.getElementById('composer-input').value`);
    assert(kept === 'touch enter test', `textarea 內容應保留，實際 ${JSON.stringify(kept)}`);
    return 'Enter 插入換行、未送出';
  });

  await check('QA-10', 'fine pointer 下 Enter 仍送出', 'pass', async () => {
    await freshApp({ selectRoom: true });
    await setTouch(false);
    const coarse = await cdp.evaluate(`window.matchMedia('(pointer: coarse)').matches`);
    if (coarse) throw new Error('環境限制：無法關閉 (pointer: coarse)，本項需 manual');
    const before = sentMessages.length;
    await typeAndEnter('desktop enter test');
    const t0 = Date.now();
    while (sentMessages.length === before && Date.now() - t0 < 3000) await sleep(80);
    assert(sentMessages.length === before + 1, `Enter 應送出訊息，sentMessages 停在 ${sentMessages.length}`);
    return `已送出，共 ${sentMessages.length} 則`;
  });

  // --- QA-11 P1：抽屜關閉時的 tab 可達性 ---
  await setupFor('QA-11', () => freshApp());
  await check('QA-11', '抽屜關閉時不留在 tab 順序（visibility/inert）', 'pass', async () => {
    const st = await cdp.evaluate(`(() => {
      const sb = document.querySelector('.sidebar');
      if (!sb) return null;
      const cs = getComputedStyle(sb);
      return { visibility: cs.visibility, inert: sb.inert === true, hasInertAttr: sb.hasAttribute('inert'), transform: cs.transform };
    })()`);
    assert(st, '找不到 .sidebar');
    const removed = st.visibility === 'hidden' || st.inert || st.hasInertAttr;
    assert(removed, `抽屜關閉時仍在 tab 順序：visibility=${st.visibility} inert=${st.inert}（僅靠 transform: ${st.transform} 移出畫面）`);
    return '已脫離 tab 順序';
  });

  // --- QA-14..QA-18：e28ff05「stop generating random guest names on room enter」---
  // 舊行為：selectRoom 一律呼叫 joinRoom(roomId, '')，後端會回 guest-XXXX，
  // 前端再把它寫進 localStorage —— 每個新訪客都被塞一個隨機名字。
  await setupFor('QA-14', () => freshApp({ selectRoom: true, clearStorage: true }));
  await check('QA-14', '空名稱進入房間：不呼叫 join、不產生 guest-XXXX', 'pass', async () => {
    assert(joinCalls.length === 0, `進入房間不應呼叫 /join，實際 ${joinCalls.length} 次：${JSON.stringify(joinCalls)}`);
    const chips = await cdp.evaluate(
      `Array.from(document.querySelectorAll('.member-chip')).map((e) => e.textContent).filter((t) => t.includes('guest-'))`,
    );
    assert(chips.length === 0, `成員列出現隨機 guest 名稱：${JSON.stringify(chips)}`);
    const val = await cdp.evaluate(`document.getElementById('human-name-input')?.value ?? '<missing>'`);
    assert(val === '', `名稱輸入框應為空，實際 ${JSON.stringify(val)}`);
    const ls = await cdp.evaluate(`localStorage.getItem('agent_room_human_name')`);
    assert(ls === null, `localStorage 不應被寫入，實際 ${JSON.stringify(ls)}`);
    return 'join 呼叫 0 次、無 guest 名稱、localStorage 空白';
  });

  await setupFor('QA-15', () => freshApp({ selectRoom: true, clearStorage: true }));
  await check('QA-15', '名稱輸入框 placeholder 為「預設 human」', 'pass', async () => {
    const ph = await cdp.evaluate(
      `document.getElementById('human-name-input')?.getAttribute('placeholder') ?? '<missing>'`,
    );
    assert(ph === '預設 human', `placeholder 應為「預設 human」，實際 ${JSON.stringify(ph)}`);
    return `placeholder = ${ph}`;
  });

  await setupFor('QA-16', () => freshApp({ selectRoom: true, clearStorage: true }));
  await check('QA-16', '空名稱下送訊：sender 為 human、送訊時才 join', 'pass', async () => {
    await sendFromComposer('identity probe 16');
    const last = sentMessages.at(-1);
    assert(last.sender === 'human', `sender 應為 human，實際 ${last.sender}`);
    assert(joinCalls.at(-1) === 'human', `送訊時應以 human 加入，實際 joinCalls=${JSON.stringify(joinCalls)}`);
    return `sender=${last.sender}、joinCalls=${JSON.stringify(joinCalls)}`;
  });

  await setupFor('QA-17', () => freshApp({ selectRoom: true, clearStorage: true }));
  await check('QA-17', '設定名稱後送訊：sender 為該名稱且持久化', 'pass', async () => {
    await setHumanName('qa-human');
    const ls = await cdp.evaluate(`localStorage.getItem('agent_room_human_name')`);
    assert(ls === 'qa-human', `localStorage 應為 qa-human，實際 ${JSON.stringify(ls)}`);
    await sendFromComposer('identity probe 17');
    assert(sentMessages.at(-1).sender === 'qa-human', `sender 應為 qa-human，實際 ${sentMessages.at(-1).sender}`);
    return `sender=${sentMessages.at(-1).sender}、localStorage=${ls}`;
  });

  await setupFor('QA-18', () => freshApp({ selectRoom: true, clearStorage: true }));
  await check('QA-18', '清空名稱會從 localStorage 移除（而非存空字串）', 'pass', async () => {
    await setHumanName('qa-tmp');
    const mid = await cdp.evaluate(`localStorage.getItem('agent_room_human_name')`);
    assert(mid === 'qa-tmp', `前置：localStorage 應為 qa-tmp，實際 ${JSON.stringify(mid)}`);
    await setHumanName('');
    const ls = await cdp.evaluate(`localStorage.getItem('agent_room_human_name')`);
    assert(ls === null, `清空後 localStorage 應無此 key，實際 ${JSON.stringify(ls)}`);
    return 'localStorage key 已移除';
  });

  // --- QA-19：4ca7a96 markdown rendering + DOMPurify sanitize ---
  await setupFor('QA-19', () => freshApp({ selectRoom: true, clearStorage: true }));
  await check('QA-19', '訊息 HTML 被 DOMPurify 清除，但 markdown 仍渲染', 'pass', async () => {
    const payload = [
      '# markdown title',
      '',
      '<script>window.__xss = 1</script>',
      '',
      '<img src=x onerror="window.__xss = 2">',
      '',
      '[link](https://example.com)',
    ].join('\n');
    await postMessageToRoom(payload);
    await waitFor(`document.querySelectorAll('.msg-body').length > 1`, { timeout: 5000 });
    const res = await cdp.evaluate(`(() => {
      const bodies = Array.from(document.querySelectorAll('.msg-body'));
      const last = bodies[bodies.length - 1];
      const a = last.querySelector('a[href="https://example.com"]');
      return {
        scripts: last.querySelectorAll('script').length,
        onerror: last.querySelectorAll('[onerror]').length,
        h1: last.querySelectorAll('h1').length,
        anchor: a ? 1 : 0,
        rel: a ? a.getAttribute('rel') : null,
        xss: String(window.__xss),
      };
    })()`);
    assert(res.scripts === 0, `DOMPurify 未清除 <script>，實際 ${res.scripts} 個`);
    assert(res.onerror === 0, `DOMPurify 未清除 onerror，實際 ${res.onerror} 個`);
    assert(res.xss === 'undefined', `XSS 執行了：window.__xss = ${res.xss}`);
    assert(res.h1 >= 1, `markdown 標題未渲染（h1=${res.h1}）`);
    assert(res.anchor === 1, 'markdown 連結未渲染');
    assert(res.rel === 'noopener noreferrer', `連結 rel 應為 noopener noreferrer，實際 ${res.rel}`);
    return `script=${res.scripts} onerror=${res.onerror} h1=${res.h1} link=${res.anchor} rel=${res.rel}`;
  });
}

// ---------------------------------------------------------------------------
// Static checks
// ---------------------------------------------------------------------------

async function runStaticChecks() {
  const css = await readFile(join(ROOT, 'web', 'src', 'style.css'), 'utf8');
  const html = await readFile(join(ROOT, 'web', 'index.html'), 'utf8');

  const mqIdx = css.indexOf('@media (max-width: 768px)');
  const block = mqIdx >= 0 ? css.slice(mqIdx) : '';

  await check('QA-12', 'mobile media query 內 .main-header 含 safe-area-inset-top（P3）', 'pass', async () => {
    assert(mqIdx >= 0, 'style.css 找不到 @media (max-width: 768px)');
    const rule = block.match(/\.main-header\s*\{([^}]*)\}/);
    assert(rule, 'mobile media query 內找不到 .main-header 規則');
    assert(/safe-area-inset-top/.test(rule[1]), `.main-header 在 mobile 下缺少 env(safe-area-inset-top)，橫屏瀏海設備會遮住 ☰ 與房間標題`);
    return 'safe-area inset 已套用';
  });

  await check('QA-13', 'index.html theme-color 與 CSS --bg 一致', 'pass', async () => {
    const theme = html.match(/name="theme-color"\s+content="([^"]+)"/);
    assert(theme, 'index.html 缺少 theme-color meta');
    const bg = css.match(/--bg:\s*([^;]+);/);
    assert(bg, 'style.css 缺少 --bg');
    assert(theme[1].trim().toLowerCase() === bg[1].trim().toLowerCase(), `theme-color=${theme[1]} 與 --bg=${bg[1]} 不一致`);
    return `皆為 ${theme[1]}`;
  });
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

function report() {
  // CJK 字符佔兩個終端列寬，直接 padEnd 會對不齊
  const dispWidth = (s) => {
    let w = 0;
    for (const ch of String(s)) {
      const c = ch.codePointAt(0);
      const wide =
        (c >= 0x1100 && c <= 0x115f) ||
        c === 0x2329 ||
        c === 0x232a ||
        (c >= 0x2e80 && c <= 0xa4cf) ||
        (c >= 0xac00 && c <= 0xd7a3) ||
        (c >= 0xf900 && c <= 0xfaff) ||
        (c >= 0xfe30 && c <= 0xfe6f) ||
        (c >= 0xff00 && c <= 0xff60) ||
        (c >= 0xffe0 && c <= 0xffe6);
      w += wide ? 2 : 1;
    }
    return w;
  };
  const pad = (s, n) => {
    const str = String(s);
    return str + ' '.repeat(Math.max(0, n - dispWidth(str)));
  };
  const mark = (r) => (r.status === 'PASS' ? '✓ PASS' : r.status === 'SKIP' ? '– SKIP' : '✗ FAIL');
  // 按 ID 數字排序輸出，讓報告順序與清單一致（E2E 與靜態檢查分批執行）
  const sorted = [...results].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));

  console.log('');
  console.log('═'.repeat(96));
  console.log(`  agent-room Web QA 報告${only ? `（filter: ${only.join(', ')}）` : ''}`);
  console.log('═'.repeat(96));
  for (const r of sorted) {
    const tag = r.expect === 'fail' ? ' [預期失敗]' : '';
    const flag = r.verdict === 'as-expected' || r.verdict === 'skipped' ? '' : '   <<< 與預期不符';
    console.log(`${pad(r.id, 7)} ${mark(r)}  ${pad(r.title, 48)}${tag}${flag}`);
    if (r.status !== 'PASS' && r.status !== 'SKIP') {
      console.log(`        └─ ${r.detail}`);
    }
  }
  console.log('─'.repeat(96));
  const run = results.filter((r) => r.status !== 'SKIP');
  const passed = run.filter((r) => r.status === 'PASS').length;
  const failed = run.filter((r) => r.status === 'FAIL').length;
  const skipped = results.length - run.length;
  const unexpected = run.filter((r) => r.verdict !== 'as-expected');
  console.log(`  執行 ${run.length} 項（跳過 ${skipped}）：${passed} 通過 / ${failed} 失敗`);
  console.log(`  與預期不符：${unexpected.length} 項${unexpected.length ? '（' + unexpected.map((r) => r.id).join(', ') + '）' : ''}`);
  console.log('═'.repeat(96));
  return unexpected.length === 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function findChrome() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    join(process.env.LOCALAPPDATA ?? '', 'Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  return candidates.find((p) => p && existsSync(p));
}

async function main() {
  if (!existsSync(join(DIST, 'index.html'))) {
    console.error(`找不到 ${DIST}\\index.html — 請先執行：cd web && npm run build`);
    process.exit(2);
  }
  const chromePath = await findChrome();
  if (!chromePath) {
    console.error('找不到 Chrome 或 Edge');
    process.exit(2);
  }
  console.log(`Chrome: ${chromePath}`);
  console.log(`Serving ${DIST} at ${BASE}`);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, BASE);
    try {
      if (await handleAPI(req, res, url.pathname)) return;
      await serveStatic(req, res, url.pathname);
    } catch (e) {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(e));
    }
  });
  await new Promise((r) => server.listen(HTTP_PORT, '127.0.0.1', r));

  const profile = await mkdtemp(join(tmpdir(), 'agent-room-qa-'));
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-extensions',
      '--disable-background-networking',
      '--hide-scrollbars',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let exitCode = 0;
  try {
    cdp = await CDP.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await runChecklist();
    await runStaticChecks();
    exitCode = report();
  } catch (e) {
    console.error(`\nQA harness 錯誤：${e.stack ?? e}`);
    exitCode = 2;
  } finally {
    try {
      chrome.kill();
    } catch {}
    server.close();
    await rm(profile, { recursive: true, force: true }).catch(() => {});
    // give the WS a moment to flush
    await sleep(150);
  }
  process.exit(exitCode);
}

await main();
