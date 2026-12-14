import './style.css';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import {
  createRoom,
  getRoom,
  joinRoom,
  listMessages,
  listRooms,
  sendMessage,
  updateRoom,
  type Member,
  type Message,
  type Room,
} from './api';

marked.use({
  gfm: true,
  breaks: true,
});

const STORAGE_NAME_KEY = 'agent_room_human_name';

interface State {
  rooms: Room[];
  selectedRoomId: string | null;
  activeRoom: Room | null;
  members: Member[];
  messages: Message[];
  searchQuery: string;
  includeArchived: boolean;
  humanName: string;
  showCreateModal: boolean;
  mentionFilter: string | null;
  mentionIndex: number;
}

const state: State = {
  rooms: [],
  selectedRoomId: null,
  activeRoom: null,
  members: [],
  messages: [],
  searchQuery: '',
  includeArchived: false,
  humanName: localStorage.getItem(STORAGE_NAME_KEY) || '',
  showCreateModal: false,
  mentionFilter: null,
  mentionIndex: 0,
};

let sse: EventSource | null = null;
let searchTimer: number | null = null;
let scrollRaf: number | null = null;

interface SenderTheme {
  accent: string;
  bg: string;
  border: string;
}

const SENDER_PALETTE: SenderTheme[] = [
  { accent: '#5b8cff', bg: 'rgba(91, 140, 255, 0.09)', border: 'rgba(91, 140, 255, 0.34)' },
  { accent: '#34d399', bg: 'rgba(52, 211, 153, 0.09)', border: 'rgba(52, 211, 153, 0.34)' },
  { accent: '#a78bfa', bg: 'rgba(167, 139, 250, 0.09)', border: 'rgba(167, 139, 250, 0.34)' },
  { accent: '#fbbf24', bg: 'rgba(251, 191, 36, 0.08)', border: 'rgba(251, 191, 36, 0.32)' },
  { accent: '#fb7185', bg: 'rgba(251, 113, 133, 0.09)', border: 'rgba(251, 113, 133, 0.34)' },
  { accent: '#22d3ee', bg: 'rgba(34, 211, 238, 0.08)', border: 'rgba(34, 211, 238, 0.32)' },
  { accent: '#fb923c', bg: 'rgba(251, 146, 60, 0.09)', border: 'rgba(251, 146, 60, 0.34)' },
  { accent: '#f472b6', bg: 'rgba(244, 114, 182, 0.09)', border: 'rgba(244, 114, 182, 0.34)' },
  { accent: '#a3e635', bg: 'rgba(163, 230, 53, 0.08)', border: 'rgba(163, 230, 53, 0.32)' },
  { accent: '#38bdf8', bg: 'rgba(56, 189, 248, 0.09)', border: 'rgba(56, 189, 248, 0.34)' },
];

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function buildSenderColorMap(): Map<string, SenderTheme> {
  const names = Array.from(
    new Set([
      ...state.members.map((m) => m.name),
      ...state.messages.map((m) => m.sender),
    ])
  );
  const used = new Set<number>();
  const map = new Map<string, SenderTheme>();

  for (const name of names) {
    let idx = hashString(name) % SENDER_PALETTE.length;
    if (used.size < SENDER_PALETTE.length) {
      while (used.has(idx)) {
        idx = (idx + 1) % SENDER_PALETTE.length;
      }
      used.add(idx);
    }
    map.set(name, SENDER_PALETTE[idx]);
  }
  return map;
}

function getSenderTheme(sender: string, colorMap?: Map<string, SenderTheme>): SenderTheme {
  const map = colorMap ?? buildSenderColorMap();
  return map.get(sender) ?? SENDER_PALETTE[hashString(sender) % SENDER_PALETTE.length];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function highlightMentionsInElement(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (parent && !parent.closest('code, pre, a, .mention')) {
      textNodes.push(node as Text);
    }
    node = walker.nextNode();
  }

  const mentionRe = /@([A-Za-z0-9_.\-\u4e00-\u9fff]+)/g;
  for (const textNode of textNodes) {
    const value = textNode.nodeValue;
    if (!value || !value.includes('@')) continue;

    mentionRe.lastIndex = 0;
    let lastIdx = 0;
    let match: RegExpExecArray | null;
    const frag = document.createDocumentFragment();
    let replaced = false;

    while ((match = mentionRe.exec(value)) !== null) {
      replaced = true;
      if (match.index > lastIdx) {
        frag.appendChild(document.createTextNode(value.slice(lastIdx, match.index)));
      }
      const span = document.createElement('span');
      const name = match[1];
      span.className = name.toLowerCase() === 'all' ? 'mention all' : 'mention';
      span.textContent = `@${name}`;
      frag.appendChild(span);
      lastIdx = match.index + match[0].length;
    }

    if (!replaced) continue;
    if (lastIdx < value.length) {
      frag.appendChild(document.createTextNode(value.slice(lastIdx)));
    }
    textNode.parentNode?.replaceChild(frag, textNode);
  }
}

function formatContent(content: string): string {
  const rawHtml = marked.parse(content, { async: false }) as string;
  const cleanHtml = DOMPurify.sanitize(rawHtml);
  const container = document.createElement('div');
  container.innerHTML = cleanHtml;
  highlightMentionsInElement(container);
  container.querySelectorAll<HTMLAnchorElement>('a').forEach((a) => {
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  });
  return container.innerHTML;
}

function getPlainPreview(content: string, maxLen = 46): string {
  const collapsed = content
    .replace(/```[\s\S]*?```/g, '[程式碼]')
    .replace(/[#>*`_~\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen)}…` : collapsed;
}

function showToast(text: string): void {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2200);
}

function closeSSE(): void {
  if (sse) {
    sse.close();
    sse = null;
  }
}

function openSSE(roomId: string): void {
  closeSSE();
  sse = new EventSource(`/api/rooms/${encodeURIComponent(roomId)}/events`);

  sse.addEventListener('message', (ev) => {
    const msg = JSON.parse((ev as MessageEvent).data) as Message;
    if (state.selectedRoomId !== roomId) return;
    if (!state.messages.some((m) => m.id === msg.id)) {
      state.messages.push(msg);
      if (!state.members.some((m) => m.name === msg.sender)) {
        state.members.push({
          room_id: roomId,
          name: msg.sender,
          role: 'agent',
          joined_at: msg.created_at,
        });
      }
      renderMessages();
      renderMembers();
    }
  });

  sse.addEventListener('member_joined', (ev) => {
    const member = JSON.parse((ev as MessageEvent).data) as Member;
    if (state.selectedRoomId !== roomId) return;
    if (!state.members.some((m) => m.name === member.name)) {
      state.members.push(member);
      renderMembers();
    }
  });

  sse.addEventListener('room_updated', (ev) => {
    const room = JSON.parse((ev as MessageEvent).data) as Room;
    if (state.selectedRoomId === roomId) {
      state.activeRoom = room;
      renderMainHeader();
    }
    void refreshRooms();
  });
}

async function refreshRooms(): Promise<void> {
  state.rooms = await listRooms(state.searchQuery, state.includeArchived);
  renderRoomList();
}

async function selectRoom(roomId: string): Promise<void> {
  state.selectedRoomId = roomId;
  const [{ room, members }, msgs, joined] = await Promise.all([
    getRoom(roomId),
    listMessages(roomId, 0, 200),
    joinRoom(roomId, state.humanName, 'human'),
  ]);

  if (!state.humanName) {
    state.humanName = joined.member.name;
    localStorage.setItem(STORAGE_NAME_KEY, state.humanName);
  }

  state.activeRoom = room;
  state.members = members.some((m) => m.name === joined.member.name)
    ? members
    : [...members, joined.member];
  state.messages = msgs;

  render();
  openSSE(roomId);
  scrollMessagesToBottom();
}

function scrollMessagesToBottom(): void {
  const list = document.getElementById('messages-list');
  if (list) list.scrollTop = list.scrollHeight;
}

function getMentionCandidates(): string[] {
  if (state.mentionFilter === null) return [];
  const q = state.mentionFilter.toLowerCase();
  const names = ['all', ...state.members.map((m) => m.name)];
  const unique = Array.from(new Set(names));
  return unique.filter((n) => n.toLowerCase().includes(q));
}

function renderRoomList(): void {
  const container = document.getElementById('room-list');
  if (!container) return;
  if (state.rooms.length === 0) {
    container.innerHTML = `<div class="empty-state">目前沒有符合的會議室</div>`;
    return;
  }
  container.innerHTML = state.rooms
    .map(
      (r) => `
      <div class="room-item ${r.id === state.selectedRoomId ? 'active' : ''}" data-room-id="${escapeHtml(r.id)}">
        <div class="room-item-title">
          <span>${escapeHtml(r.name)}</span>
          ${r.archived ? '<span class="badge">已歸檔</span>' : ''}
        </div>
        <div class="room-item-topic">${escapeHtml(r.topic || '無主題')}</div>
      </div>`
    )
    .join('');

  container.querySelectorAll<HTMLElement>('.room-item').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.roomId;
      if (id) void selectRoom(id);
    });
  });
}

function renderMembers(): void {
  const bar = document.getElementById('members-bar');
  if (!bar) return;
  const colorMap = buildSenderColorMap();
  bar.innerHTML =
    `<span style="color:var(--muted)">成員 (${state.members.length}):</span>` +
    state.members
      .map((m) => {
        const theme = getSenderTheme(m.name, colorMap);
        return `<span class="member-chip ${m.role === 'human' ? 'human' : ''}" style="--sender-accent:${theme.accent};--sender-border:${theme.border};"><span class="member-dot" style="background:${theme.accent};"></span>${escapeHtml(m.name)} (${m.role})</span>`;
      })
      .join('');
}

function renderMainHeader(): void {
  const header = document.getElementById('main-header');
  if (!header || !state.activeRoom) return;
  const r = state.activeRoom;
  header.innerHTML = `
    <div class="room-meta">
      <h2>${escapeHtml(r.name)} <span class="badge">#${escapeHtml(r.id)}</span></h2>
      <p>${escapeHtml(r.topic || '未設定會議主題')}</p>
    </div>
    <div class="header-actions">
      <div class="identity-box">
        <span>我的名稱:</span>
        <input id="human-name-input" class="input identity-input" value="${escapeHtml(state.humanName)}" placeholder="留空隨機" />
      </div>
      <button id="copy-invite-btn" class="btn">複製 Agent 邀請指令</button>
      <button id="archive-btn" class="btn">${r.archived ? '取消歸檔' : '歸檔房間'}</button>
    </div>
  `;

  const nameInput = document.getElementById('human-name-input') as HTMLInputElement | null;
  nameInput?.addEventListener('change', async () => {
    const next = nameInput.value.trim();
    localStorage.setItem(STORAGE_NAME_KEY, next);
    state.humanName = next;
    if (state.selectedRoomId) {
      const joined = await joinRoom(state.selectedRoomId, next, 'human');
      state.humanName = joined.member.name;
      localStorage.setItem(STORAGE_NAME_KEY, state.humanName);
      nameInput.value = state.humanName;
      showToast(`已切換名稱為 ${state.humanName}`);
    }
  });

  document.getElementById('copy-invite-btn')?.addEventListener('click', async () => {
    const promptText = `加入 agent-room 的「${r.name}」(room_id: ${r.id}) 會議室，以目前專案名稱作為代稱發言並持續監聽等待回覆。`;
    await navigator.clipboard.writeText(promptText);
    showToast('已複製 Agent 邀請指令');
  });

  document.getElementById('archive-btn')?.addEventListener('click', async () => {
    await updateRoom(r.id, { archived: !r.archived });
    showToast(r.archived ? '已取消歸檔' : '已歸檔房間');
  });
}

function updateActiveDot(): void {
  const list = document.getElementById('messages-list');
  const rail = document.getElementById('dot-rail');
  if (!list || !rail || state.messages.length === 0) return;

  const listRect = list.getBoundingClientRect();
  const focusY = listRect.top + listRect.height * 0.45;

  let activeId: number | null = null;
  let bestDist = Infinity;

  list.querySelectorAll<HTMLElement>('.msg[data-msg-id]').forEach((el) => {
    const rect = el.getBoundingClientRect();
    const mid = (rect.top + rect.bottom) / 2;
    const dist = Math.abs(mid - focusY);
    if (dist < bestDist) {
      bestDist = dist;
      activeId = Number(el.dataset.msgId);
    }
  });

  if (list.scrollTop + list.clientHeight >= list.scrollHeight - 8) {
    activeId = state.messages[state.messages.length - 1].id;
  } else if (list.scrollTop <= 4) {
    activeId = state.messages[0].id;
  }

  rail.querySelectorAll<HTMLElement>('.dot-item').forEach((dot) => {
    const isActive = Number(dot.dataset.msgId) === activeId;
    dot.classList.toggle('active', isActive);
    if (isActive) {
      dot.scrollIntoView({ block: 'nearest' });
    }
  });
}

function renderDotRail(colorMap: Map<string, SenderTheme>): void {
  const rail = document.getElementById('dot-rail');
  const tooltip = document.getElementById('dot-tooltip');
  if (!rail) return;

  if (state.messages.length === 0) {
    rail.innerHTML = '';
    if (tooltip) tooltip.style.display = 'none';
    return;
  }

  rail.innerHTML = state.messages
    .map((m) => {
      const theme = getSenderTheme(m.sender, colorMap);
      const preview = getPlainPreview(m.content);
      return `<button type="button" class="dot-item" data-msg-id="${m.id}" data-sender="${escapeHtml(m.sender)}" data-preview="${escapeHtml(preview)}" style="--dot-color:${theme.accent};" aria-label="跳至 #${m.id} ${escapeHtml(m.sender)}"></button>`;
    })
    .join('');

  rail.querySelectorAll<HTMLElement>('.dot-item').forEach((dot) => {
    dot.addEventListener('click', () => {
      const id = dot.dataset.msgId;
      const target = id ? document.getElementById(`msg-${id}`) : null;
      if (!target) return;
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.remove('flash');
      void target.offsetWidth;
      target.classList.add('flash');
    });

    dot.addEventListener('mouseenter', () => {
      if (!tooltip) return;
      const id = dot.dataset.msgId || '';
      const sender = dot.dataset.sender || '';
      const preview = dot.dataset.preview || '';
      const dotColor = dot.style.getPropertyValue('--dot-color') || 'var(--accent)';
      tooltip.innerHTML = `<span class="dot-tooltip-sender" style="color:${dotColor};">${escapeHtml(sender)}</span> <span class="dot-tooltip-id">#${escapeHtml(id)}</span><div class="dot-tooltip-preview">${escapeHtml(preview || '(空白訊息)')}</div>`;
      tooltip.style.display = 'block';

      const stage = rail.parentElement;
      if (stage) {
        const stageRect = stage.getBoundingClientRect();
        const dotRect = dot.getBoundingClientRect();
        const top = Math.max(8, Math.min(stageRect.height - tooltip.offsetHeight - 8, dotRect.top - stageRect.top - tooltip.offsetHeight / 2 + dotRect.height / 2));
        tooltip.style.top = `${top}px`;
      }
    });

    dot.addEventListener('mouseleave', () => {
      if (tooltip) tooltip.style.display = 'none';
    });
  });
}

function renderMessages(): void {
  const list = document.getElementById('messages-list');
  if (!list) return;
  const colorMap = buildSenderColorMap();

  if (state.messages.length === 0) {
    list.innerHTML = `<div class="empty-state">尚無訊息，輸入內容或 @某人 開始討論吧！</div>`;
    renderDotRail(colorMap);
    return;
  }

  const humanSet = new Set(state.members.filter((m) => m.role === 'human').map((m) => m.name));
  list.innerHTML = state.messages
    .map((m) => {
      const isHuman = humanSet.has(m.sender);
      const isSelf = m.sender === state.humanName;
      const theme = getSenderTheme(m.sender, colorMap);
      const timeStr = new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      return `
        <div id="msg-${m.id}" data-msg-id="${m.id}" class="msg ${isSelf ? 'self' : ''}" style="--sender-accent:${theme.accent};--sender-bg:${theme.bg};--sender-border:${theme.border};">
          <div class="msg-head">
            <span class="msg-sender ${isHuman ? 'human' : ''}">${escapeHtml(m.sender)}</span>
            <span class="msg-time">${escapeHtml(timeStr)}</span>
            <span class="msg-id">#${m.id}</span>
          </div>
          <div class="msg-body">${formatContent(m.content)}</div>
        </div>
      `;
    })
    .join('');
  renderDotRail(colorMap);
  scrollMessagesToBottom();
  updateActiveDot();
}

function renderAutocomplete(): void {
  const box = document.getElementById('mention-autocomplete');
  if (!box) return;
  const candidates = getMentionCandidates();
  if (candidates.length === 0) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  if (state.mentionIndex >= candidates.length) state.mentionIndex = 0;
  box.style.display = 'block';
  box.innerHTML = candidates
    .map(
      (c, i) =>
        `<div class="autocomplete-item ${i === state.mentionIndex ? 'active' : ''}" data-name="${escapeHtml(c)}">@${escapeHtml(c)}</div>`
    )
    .join('');

  box.querySelectorAll<HTMLElement>('.autocomplete-item').forEach((item) => {
    item.addEventListener('mousedown', (e) => {
      e.preventDefault();
      applyMention(item.dataset.name || '');
    });
  });
}

function applyMention(name: string): void {
  const textarea = document.getElementById('composer-input') as HTMLTextAreaElement | null;
  if (!textarea || !name) return;
  const pos = textarea.selectionStart;
  const before = textarea.value.slice(0, pos);
  const after = textarea.value.slice(pos);
  const replaced = before.replace(/@([A-Za-z0-9_.\-\u4e00-\u9fff]*)$/, `@${name} `);
  textarea.value = replaced + after;
  textarea.focus();
  textarea.selectionStart = textarea.selectionEnd = replaced.length;
  state.mentionFilter = null;
  renderAutocomplete();
}

function render(): void {
  const app = document.getElementById('app');
  if (!app) return;

  app.innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <div class="sidebar-header">
          <span class="brand">agent-room</span>
          <button id="new-room-btn" class="btn btn-primary">+ 開新房間</button>
        </div>
        <div class="sidebar-controls">
          <input id="search-input" class="input" placeholder="搜尋房間名稱或主題..." value="${escapeHtml(state.searchQuery)}" />
          <label class="checkbox-row">
            <input id="archived-toggle" type="checkbox" ${state.includeArchived ? 'checked' : ''} />
            顯示已歸檔房間
          </label>
        </div>
        <div id="room-list" class="room-list"></div>
      </aside>
      <main class="main">
        ${
          state.activeRoom
            ? `
            <div id="main-header" class="main-header"></div>
            <div id="members-bar" class="members-bar"></div>
            <div class="messages-stage">
              <nav id="dot-rail" class="dot-rail" aria-label="訊息快速導覽"></nav>
              <div id="dot-tooltip" class="dot-tooltip" style="display:none;"></div>
              <div id="messages-list" class="messages"></div>
            </div>
            <div class="composer-wrap">
              <div id="mention-autocomplete" class="autocomplete" style="display:none;"></div>
              <div class="composer">
                <textarea id="composer-input" class="input" rows="2" placeholder="輸入訊息... 可使用 @ 提及成員或 @all (Enter 送出，Shift+Enter 換行)"></textarea>
                <button id="send-btn" class="btn btn-primary">送出</button>
              </div>
            </div>
          `
            : `<div class="empty-state">請從左側選擇或建立一個會議室</div>`
        }
      </main>
    </div>
    ${
      state.showCreateModal
        ? `
        <div id="modal-backdrop" class="modal-backdrop">
          <form id="create-room-form" class="modal">
            <h3>建立新會議室</h3>
            <input id="new-room-name" class="input" placeholder="房間名稱 (例: api-sync)" required />
            <input id="new-room-topic" class="input" placeholder="會議主題 (選填)" />
            <div class="modal-actions">
              <button type="button" id="cancel-modal-btn" class="btn">取消</button>
              <button type="submit" class="btn btn-primary">建立並進入</button>
            </div>
          </form>
        </div>
      `
        : ''
    }
  `;

  renderRoomList();
  if (state.activeRoom) {
    renderMainHeader();
    renderMembers();
    renderMessages();
  }

  document.getElementById('new-room-btn')?.addEventListener('click', () => {
    state.showCreateModal = true;
    render();
    (document.getElementById('new-room-name') as HTMLInputElement | null)?.focus();
  });

  document.getElementById('cancel-modal-btn')?.addEventListener('click', () => {
    state.showCreateModal = false;
    render();
  });

  document.getElementById('create-room-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = (document.getElementById('new-room-name') as HTMLInputElement).value.trim();
    const topic = (document.getElementById('new-room-topic') as HTMLInputElement).value.trim();
    if (!name) return;
    const room = await createRoom(name, topic);
    state.showCreateModal = false;
    await refreshRooms();
    await selectRoom(room.id);
  });

  const searchInput = document.getElementById('search-input') as HTMLInputElement | null;
  searchInput?.addEventListener('input', () => {
    state.searchQuery = searchInput.value;
    if (searchTimer) window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => void refreshRooms(), 180);
  });

  const archivedToggle = document.getElementById('archived-toggle') as HTMLInputElement | null;
  archivedToggle?.addEventListener('change', () => {
    state.includeArchived = archivedToggle.checked;
    void refreshRooms();
  });

  const composer = document.getElementById('composer-input') as HTMLTextAreaElement | null;
  const doSend = async () => {
    if (!composer || !state.selectedRoomId) return;
    const text = composer.value.trim();
    if (!text) return;
    const sender = state.humanName || 'human';
    composer.value = '';
    state.mentionFilter = null;
    renderAutocomplete();
    await sendMessage(state.selectedRoomId, sender, text);
  };

  composer?.addEventListener('input', () => {
    const before = composer.value.slice(0, composer.selectionStart);
    const match = before.match(/@([A-Za-z0-9_.\-\u4e00-\u9fff]*)$/);
    if (match) {
      state.mentionFilter = match[1];
      state.mentionIndex = 0;
    } else {
      state.mentionFilter = null;
    }
    renderAutocomplete();
  });

  composer?.addEventListener('keydown', (e) => {
    const candidates = getMentionCandidates();
    if (state.mentionFilter !== null && candidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.mentionIndex = (state.mentionIndex + 1) % candidates.length;
        renderAutocomplete();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.mentionIndex = (state.mentionIndex - 1 + candidates.length) % candidates.length;
        renderAutocomplete();
        return;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault();
        applyMention(candidates[state.mentionIndex]);
        return;
      }
      if (e.key === 'Escape') {
        state.mentionFilter = null;
        renderAutocomplete();
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void doSend();
    }
  });

  document.getElementById('send-btn')?.addEventListener('click', () => void doSend());

  const messagesList = document.getElementById('messages-list');
  messagesList?.addEventListener('scroll', () => {
    if (scrollRaf !== null) return;
    scrollRaf = window.requestAnimationFrame(() => {
      scrollRaf = null;
      updateActiveDot();
    });
  });
}

async function init(): Promise<void> {
  render();
  await refreshRooms();
}

void init();
