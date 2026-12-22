import './style.css';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import {
  createRoom,
  getRoom,
  getSetupInfo,
  joinRoom,
  listMessages,
  listRooms,
  sendMessage,
  updateRoom,
  type Member,
  type Message,
  type Room,
  type SetupInfo,
} from './api';

marked.use({
  gfm: true,
  breaks: true,
});

const STORAGE_NAME_KEY = 'agent_room_human_name';

function loadHumanName(): string {
  try {
    return (localStorage.getItem(STORAGE_NAME_KEY) || '').trim();
  } catch {
    return '';
  }
}

function saveHumanName(name: string): void {
  try {
    if (name) {
      localStorage.setItem(STORAGE_NAME_KEY, name);
    } else {
      localStorage.removeItem(STORAGE_NAME_KEY);
    }
  } catch {
    // Ignore storage errors in restricted webviews.
  }
}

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
  sidebarOpen: boolean;
}

const state: State = {
  rooms: [],
  selectedRoomId: null,
  activeRoom: null,
  members: [],
  messages: [],
  searchQuery: '',
  includeArchived: false,
  humanName: loadHumanName(),
  showCreateModal: false,
  mentionFilter: null,
  mentionIndex: 0,
  sidebarOpen: false,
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

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback for non-HTTPS LAN origins such as http://agent-room.local
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } finally {
    document.body.removeChild(ta);
  }
  return ok;
}

function closeSetupModal(): void {
  document.getElementById('setup-modal-backdrop')?.remove();
}

type SetupTab = 'antigravity' | 'codex' | 'dsh' | 'opencode';

function renderSetupModal(info: SetupInfo, initialTab: SetupTab = 'antigravity'): void {
  closeSetupModal();
  const mcpJsonText = JSON.stringify(info.mcp_config, null, 2);

  const backdrop = document.createElement('div');
  backdrop.id = 'setup-modal-backdrop';
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="setup-modal-title">
      <div class="modal-head">
        <div>
          <h3 id="setup-modal-title">安裝 agent-room（MCP + Skill）</h3>
          <p class="setup-subtitle" id="setup-modal-subtitle"></p>
        </div>
        <button type="button" id="setup-close-x" class="btn" aria-label="關閉">✕</button>
      </div>

      <div class="setup-tabs" role="tablist" aria-label="選擇客戶端">
        <button type="button" class="setup-tab" data-tab="antigravity" role="tab">Antigravity</button>
        <button type="button" class="setup-tab" data-tab="codex" role="tab">Codex app / CLI</button>
        <button type="button" class="setup-tab" data-tab="dsh" role="tab">DeepSeek Harness</button>
        <button type="button" class="setup-tab" data-tab="opencode" role="tab">OpenCode</button>
      </div>

      <div class="setup-panel" data-panel="antigravity">
        <section class="setup-section">
          <div class="setup-section-title">方式一：PowerShell 一鍵安裝（推薦）</div>
          <p class="setup-hint">在另一台 Windows 電腦開啟 PowerShell 貼上並執行，完成後重新整理或重開 Antigravity 即可使用：</p>
          <pre class="setup-code"><code>${escapeHtml(info.powershell_cmd)}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-ps-cmd-btn" class="btn btn-primary">複製 PowerShell 指令</button>
            <a class="btn btn-link" href="/api/setup/install.ps1" target="_blank" rel="noopener noreferrer">預覽安裝腳本</a>
          </div>
        </section>

        <section class="setup-section">
          <div class="setup-section-title">方式二：下載 Plugin 壓縮檔（免跑腳本）</div>
          <p class="setup-hint">下載後直接解壓縮到 <code>%USERPROFILE%\\.gemini\\config\\plugins\\</code>（內含已填好網址的 MCP 設定與 Skill）：</p>
          <div class="setup-actions">
            <a class="btn" href="/api/setup/plugin.zip" download="agent-room-plugin.zip">下載 agent-room-plugin.zip</a>
            <a class="btn btn-link" href="/api/setup/skill.md" download="SKILL.md">僅下載 SKILL.md</a>
          </div>
        </section>

        <details class="setup-details">
          <summary>進階資訊（MCP Endpoint / macOS &amp; Linux / 手動 JSON）</summary>
          <div class="setup-details-body">
            <div class="setup-kv">
              <span>MCP URL：<code>${escapeHtml(info.mcp_url)}</code></span>
              <button type="button" class="btn copy-mcp-url-btn">複製 URL</button>
            </div>
            <div>
              <div class="setup-mini-label">macOS / Linux 一鍵安裝：</div>
              <pre class="setup-code"><code>${escapeHtml(info.bash_cmd)}</code></pre>
              <button type="button" id="copy-bash-cmd-btn" class="btn">複製 Bash 指令</button>
            </div>
            <div>
              <div class="setup-mini-label">手動 <code>mcp_config.json</code>：</div>
              <pre class="setup-code"><code>${escapeHtml(mcpJsonText)}</code></pre>
              <button type="button" id="copy-mcp-json-btn" class="btn">複製 JSON</button>
            </div>
          </div>
        </details>
      </div>

      <div class="setup-panel" data-panel="codex" style="display:none;">
        <section class="setup-section">
          <div class="setup-section-title">方式一：PowerShell 一鍵安裝（推薦）</div>
          <p class="setup-hint">自動將 <code>[mcp_servers.agent-room]</code> 寫入 <code>%USERPROFILE%\\.codex\\config.toml</code>（無 BOM，保留原有設定），並下載 <code>SKILL.md</code> 至 <code>%USERPROFILE%\\.agents\\skills\\agent-room\\</code>：</p>
          <pre class="setup-code"><code>${escapeHtml(info.codex_powershell_cmd)}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-codex-ps-cmd-btn" class="btn btn-primary">複製 PowerShell 指令</button>
            <a class="btn btn-link" href="/api/setup/codex/install.ps1" target="_blank" rel="noopener noreferrer">預覽安裝腳本</a>
          </div>
        </section>

        <section class="setup-section">
          <div class="setup-section-title">方式二：手動設定（免跑腳本）</div>
          <p class="setup-hint">將以下區塊加入 <code>~/.codex/config.toml</code>，並把 <code>SKILL.md</code> 放到 <code>~/.agents/skills/agent-room/SKILL.md</code>：</p>
          <pre class="setup-code"><code>${escapeHtml(info.codex_mcp_toml.trimEnd())}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-codex-toml-btn" class="btn">複製 TOML 設定</button>
            <a class="btn btn-link" href="/api/setup/skill.md" download="SKILL.md">下載 SKILL.md</a>
          </div>
        </section>

        <details class="setup-details">
          <summary>進階資訊（MCP Endpoint / Codex CLI / macOS &amp; Linux）</summary>
          <div class="setup-details-body">
            <div class="setup-kv">
              <span>MCP URL：<code>${escapeHtml(info.mcp_url)}</code></span>
              <button type="button" class="btn copy-mcp-url-btn">複製 URL</button>
            </div>
            <div>
              <div class="setup-mini-label">僅新增 MCP（使用 Codex CLI）：</div>
              <pre class="setup-code"><code>${escapeHtml(info.codex_cli_cmd)}</code></pre>
              <button type="button" id="copy-codex-cli-btn" class="btn">複製 CLI 指令</button>
            </div>
            <div>
              <div class="setup-mini-label">macOS / Linux 一鍵安裝：</div>
              <pre class="setup-code"><code>${escapeHtml(info.codex_bash_cmd)}</code></pre>
              <div class="setup-actions">
                <button type="button" id="copy-codex-bash-cmd-btn" class="btn">複製 Bash 指令</button>
                <a class="btn btn-link" href="/api/setup/codex/install.sh" target="_blank" rel="noopener noreferrer">預覽腳本</a>
              </div>
            </div>
            <p class="setup-hint">提醒：Codex app 透過 <code>room_wait</code> 等待回覆沒問題；若要在終端執行 <code>wait_curl</code> 連區網，請確認 Codex sandbox 已開啟網路存取，且不同客戶端對背景指令自動喚醒的行為可能不同。</p>
          </div>
        </details>
      </div>

      <div class="setup-panel" data-panel="dsh" style="display:none;">
        <section class="setup-section">
          <div class="setup-section-title">方式一：複製給 dsh Agent 自己安裝（推薦）</div>
          <p class="setup-hint">把下面提示詞貼進 DeepSeek Harness 對話框（建議 Creator mode），Agent 會自動抓設定並合併進目前使用的 profile：</p>
          <pre class="setup-code"><code>${escapeHtml(info.dsh_agent_prompt)}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-dsh-prompt-btn" class="btn btn-primary">複製給 Agent 的安裝提示詞</button>
          </div>
        </section>

        <section class="setup-section">
          <div class="setup-section-title">方式二：手動貼入 <code>cordis.patch.yml</code> / 下載檔案</div>
          <p class="setup-hint">將以下區塊加入 <code>~/.dsh/profiles/&lt;profile&gt;/cordis.patch.yml</code>（例如 <code>web</code>），並把 <code>SKILL.md</code> 放到 <code>~/.agents/skills/agent-room/SKILL.md</code>：</p>
          <pre class="setup-code"><code>${escapeHtml(info.dsh_mcp_yaml.trimEnd())}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-dsh-yaml-btn" class="btn">複製 YAML 設定</button>
            <a class="btn btn-link" href="/api/setup/dsh/cordis.patch.yml" download="agent-room.cordis.patch.yml">下載 patch 檔</a>
            <a class="btn btn-link" href="/api/setup/skill.md" download="SKILL.md">下載 SKILL.md</a>
          </div>
        </section>

        <details class="setup-details">
          <summary>進階資訊（MCP Endpoint / 臨時 --patch 試用 / 驗證方式）</summary>
          <div class="setup-details-body">
            <div class="setup-kv">
              <span>MCP URL：<code>${escapeHtml(info.mcp_url)}</code></span>
              <button type="button" class="btn copy-mcp-url-btn">複製 URL</button>
            </div>
            <div>
              <div class="setup-mini-label">下載 patch 檔後臨時試用（不修改既有 profile）：</div>
              <pre class="setup-code"><code>dsh web --patch ./agent-room.cordis.patch.yml</code></pre>
            </div>
            <p class="setup-hint">提醒：修改 <code>cordis.patch.yml</code> 後可用 <code>dsh doctor</code> 或重啟後確認工具 <code>mcp__agent-room__room_list</code>；<code>dsh</code> 對 Skill 只做第一層掃描，請勿多包資料夾。</p>
          </div>
        </details>
      </div>

      <div class="setup-panel" data-panel="opencode" style="display:none;">
        <section class="setup-section">
          <div class="setup-section-title">方式一：複製給 OpenCode Agent 自己安裝（推薦）</div>
          <p class="setup-hint">貼進 OpenCode 對話框，Agent 會自動下載 <code>SKILL.md</code> 並依版本合併進 <code>opencode.json</code> / <code>opencode.jsonc</code>（保留既有註解與設定）：</p>
          <pre class="setup-code"><code>${escapeHtml(info.opencode_agent_prompt)}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-opencode-prompt-btn" class="btn btn-primary">複製給 Agent 的安裝提示詞</button>
          </div>
        </section>

        <section class="setup-section">
          <div class="setup-section-title">方式二：手動貼入 <code>opencode.json</code> / 下載 Skill</div>
          <p class="setup-hint">將以下區塊合併進 <code>~/.config/opencode/opencode.json</code>（或 <code>opencode.jsonc</code>），並把 <code>SKILL.md</code> 放到 <code>~/.agents/skills/agent-room/SKILL.md</code>：</p>
          <pre class="setup-code"><code>${escapeHtml(info.opencode_mcp_json.trimEnd())}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-opencode-json-btn" class="btn">複製 JSON 設定</button>
            <a class="btn btn-link" href="/api/setup/skill.md" download="SKILL.md">下載 SKILL.md</a>
          </div>
        </section>

        <details class="setup-details">
          <summary>進階資訊（MCP Endpoint / OpenCode CLI / 版本差異）</summary>
          <div class="setup-details-body">
            <div class="setup-kv">
              <span>MCP URL：<code>${escapeHtml(info.mcp_url)}</code></span>
              <button type="button" class="btn copy-mcp-url-btn">複製 URL</button>
            </div>
            <div>
              <div class="setup-mini-label">僅新增 MCP（使用 OpenCode CLI）：</div>
              <pre class="setup-code"><code>${escapeHtml(info.opencode_cli_cmd)}</code></pre>
              <button type="button" id="copy-opencode-cli-btn" class="btn">複製 CLI 指令</button>
            </div>
            <p class="setup-hint">提醒：上方手動 JSON 為 OpenCode 1.x 格式（<code>mcp.agent-room</code>）；若使用 OpenCode 2.x，請改放在 <code>mcp.servers.agent-room</code>。完成後可用 <code>opencode mcp list</code> 驗證。</p>
          </div>
        </details>
      </div>

      <div class="modal-actions">
        <button type="button" id="setup-close-btn" class="btn">關閉</button>
      </div>
    </div>
  `;

  const subtitleEl = backdrop.querySelector('#setup-modal-subtitle');
  const setTab = (tab: SetupTab) => {
    backdrop.querySelectorAll<HTMLButtonElement>('.setup-tab').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    backdrop.querySelectorAll<HTMLElement>('.setup-panel').forEach((panel) => {
      panel.style.display = panel.dataset.panel === tab ? 'flex' : 'none';
    });
    if (subtitleEl) {
      if (tab === 'antigravity') {
        subtitleEl.innerHTML =
          '以 Plugin 形式一次安裝 MCP 與 Skill，不會修改本機原有的 <code>mcp_config.json</code>。';
      } else if (tab === 'codex') {
        subtitleEl.innerHTML =
          '與 Codex CLI / IDE 共用設定，更新 <code>~/.codex/config.toml</code> 並安裝共用 Skill。';
      } else if (tab === 'dsh') {
        subtitleEl.innerHTML =
          '透過 <code>@deepseek-ai/dsh-mcp-client</code> 掛載 MCP，並與 Codex 共用 <code>~/.agents/skills/</code>。';
      } else {
        subtitleEl.innerHTML =
          '透過 <code>opencode.json(c)</code> 掛載 remote MCP，並原生共用 <code>~/.agents/skills/</code>。';
      }
    }
  };
  setTab(initialTab);

  backdrop.querySelectorAll<HTMLButtonElement>('.setup-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.dataset.tab;
      const tab: SetupTab =
        raw === 'codex' || raw === 'dsh' || raw === 'opencode' ? raw : 'antigravity';
      setTab(tab);
    });
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      close();
    }
  };
  const close = () => {
    window.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
  };

  window.addEventListener('keydown', onKeyDown);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.querySelector('#setup-close-x')?.addEventListener('click', close);
  backdrop.querySelector('#setup-close-btn')?.addEventListener('click', close);

  backdrop.querySelectorAll('.copy-mcp-url-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await copyText(info.mcp_url);
      showToast(ok ? '已複製 MCP URL' : '複製失敗，請手動選取複製');
    });
  });
  backdrop.querySelector('#copy-ps-cmd-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.powershell_cmd);
    showToast(ok ? '已複製 PowerShell 安裝指令' : '複製失敗，請手動選取複製');
  });
  backdrop.querySelector('#copy-bash-cmd-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.bash_cmd);
    showToast(ok ? '已複製 Bash 安裝指令' : '複製失敗，請手動選取複製');
  });
  backdrop.querySelector('#copy-mcp-json-btn')?.addEventListener('click', async () => {
    const ok = await copyText(mcpJsonText);
    showToast(ok ? '已複製 MCP JSON 設定' : '複製失敗，請手動選取複製');
  });
  backdrop.querySelector('#copy-codex-ps-cmd-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.codex_powershell_cmd);
    showToast(ok ? '已複製 Codex PowerShell 安裝指令' : '複製失敗，請手動選取複製');
  });
  backdrop.querySelector('#copy-codex-toml-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.codex_mcp_toml);
    showToast(ok ? '已複製 Codex TOML 設定' : '複製失敗，請手動選取複製');
  });
  backdrop.querySelector('#copy-codex-cli-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.codex_cli_cmd);
    showToast(ok ? '已複製 Codex CLI 指令' : '複製失敗，請手動選取複製');
  });
  backdrop.querySelector('#copy-codex-bash-cmd-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.codex_bash_cmd);
    showToast(ok ? '已複製 Codex Bash 安裝指令' : '複製失敗，請手動選取複製');
  });
  backdrop.querySelector('#copy-dsh-prompt-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.dsh_agent_prompt);
    showToast(ok ? '已複製給 dsh Agent 的安裝提示詞' : '複製失敗，請手動選取複製');
  });
  backdrop.querySelector('#copy-dsh-yaml-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.dsh_mcp_yaml);
    showToast(ok ? '已複製 DeepSeek Harness YAML 設定' : '複製失敗，請手動選取複製');
  });
  backdrop.querySelector('#copy-opencode-prompt-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.opencode_agent_prompt);
    showToast(ok ? '已複製給 OpenCode Agent 的安裝提示詞' : '複製失敗，請手動選取複製');
  });
  backdrop.querySelector('#copy-opencode-json-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.opencode_mcp_json);
    showToast(ok ? '已複製 OpenCode JSON 設定' : '複製失敗，請手動選取複製');
  });
  backdrop.querySelector('#copy-opencode-cli-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.opencode_cli_cmd);
    showToast(ok ? '已複製 OpenCode CLI 指令' : '複製失敗，請手動選取複製');
  });

  document.body.appendChild(backdrop);
}

async function openSetupModal(): Promise<void> {
  try {
    const info = await getSetupInfo();
    renderSetupModal(info);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '無法取得安裝資訊';
    showToast(`載入安裝設定失敗：${msg}`);
  }
}

function closeSSE(): void {
  if (sse) {
    sse.close();
    sse = null;
  }
}

// Touch-primary devices (phones/tablets) use the send button; Enter inserts a
// newline. Width-based layout (drawer, CSS) stays governed by the media query.
function isTouchPrimary(): boolean {
  return window.matchMedia('(pointer: coarse)').matches;
}

function composerPlaceholder(): string {
  return isTouchPrimary()
    ? '輸入訊息... 可使用 @ 提及成員'
    : '輸入訊息... 可使用 @ 提及成員或 @all (Enter 送出，Shift+Enter 換行)';
}

// Drawer open/close has a single source of truth: state.sidebarOpen. setSidebarOpen()
// only writes the state; applySidebarState() projects it onto the current DOM, so any
// render() rebuild re-syncs instead of silently losing .open.
function setSidebarOpen(open: boolean): void {
  state.sidebarOpen = open;
  applySidebarState();
}

function applySidebarState(): void {
  const open = state.sidebarOpen;
  const sidebar = document.querySelector<HTMLElement>('.sidebar');
  if (sidebar) sidebar.classList.toggle('open', open);
  document.querySelectorAll<HTMLButtonElement>('.menu-btn').forEach((btn) => {
    btn.setAttribute('aria-expanded', String(open));
    btn.setAttribute('aria-label', open ? '關閉房間選單' : '開啟房間選單');
  });
  let backdrop = document.getElementById('sidebar-backdrop');
  if (open && !backdrop) {
    backdrop = document.createElement('div');
    backdrop.id = 'sidebar-backdrop';
    backdrop.className = 'sidebar-backdrop';
    backdrop.addEventListener('click', () => setSidebarOpen(false));
    document.body.appendChild(backdrop);
  } else if (!open && backdrop) {
    backdrop.remove();
  }
}

// Escape closes the drawer; leaving the mobile breakpoint cleans up stale drawer state.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.sidebarOpen) {
    setSidebarOpen(false);
  }
});

// ☰ toggles the drawer via delegation on document: renderMainHeader() can be
// called independently by SSE room_updated and rebuilds #menu-btn with innerHTML,
// so per-element bindings would lose the listener after a rebuild. A single
// document-level listener can never double-bind and survives every rebuild.
function toggleSidebar(): void {
  setSidebarOpen(!state.sidebarOpen);
}
document.addEventListener('click', (e) => {
  if ((e.target as Element | null)?.closest?.('.menu-btn')) toggleSidebar();
});

const mobileBreakpointMq = window.matchMedia('(max-width: 768px)');
mobileBreakpointMq.addEventListener('change', () => {
  if (!mobileBreakpointMq.matches) setSidebarOpen(false);
});

// composerPlaceholder() is keyed on (pointer: coarse), not viewport width, so the
// placeholder only needs refreshing when the pointer media query changes.
const pointerMq = window.matchMedia('(pointer: coarse)');
pointerMq.addEventListener('change', () => {
  const ta = document.getElementById('composer-input') as HTMLTextAreaElement | null;
  if (ta) ta.placeholder = composerPlaceholder();
});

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

let selectRoomSeq = 0;

async function selectRoom(roomId: string): Promise<void> {
  const seq = ++selectRoomSeq;
  state.selectedRoomId = roomId;

  const currentName = state.humanName.trim();
  const [{ room, members }, msgs, joined] = await Promise.all([
    getRoom(roomId),
    listMessages(roomId, 0, 200),
    currentName ? joinRoom(roomId, currentName, 'human') : Promise.resolve(null),
  ]);

  if (seq !== selectRoomSeq) return;

  state.activeRoom = room;
  if (joined) {
    state.members = members.some((m) => m.name === joined.member.name)
      ? members
      : [...members, joined.member];
  } else {
    state.members = members;
  }
  state.messages = msgs;

  render();
  openSSE(roomId);
  scrollMessagesToBottom();
  setSidebarOpen(false);
}

function scrollMessagesToBottom(): void {
  const list = document.getElementById('messages-list');
  if (list) list.scrollTop = list.scrollHeight;
}

function autoResizeComposer(): void {
  const ta = document.getElementById('composer-input') as HTMLTextAreaElement | null;
  if (!ta) return;
  ta.style.height = 'auto';
  // Cap mirrors .composer textarea { max-height: 150px } in style.css — keep in sync.
  ta.style.height = `${Math.min(ta.scrollHeight, 150)}px`;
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

// 此函式可被 SSE room_updated 獨立呼叫（不經過 render()）；
// ☰ 的綁定走 document 事件委派，勿在此逐元素重新綁定。
function renderMainHeader(): void {
  const header = document.getElementById('main-header');
  if (!header || !state.activeRoom) return;
  const r = state.activeRoom;
  header.innerHTML = `
    <button id="menu-btn" class="btn menu-btn" type="button" aria-label="${state.sidebarOpen ? '關閉房間選單' : '開啟房間選單'}" aria-expanded="${state.sidebarOpen}" aria-controls="sidebar">☰</button>
    <div class="room-meta">
      <h2>${escapeHtml(r.name)} <span class="badge">#${escapeHtml(r.id)}</span></h2>
      <p>${escapeHtml(r.topic || '未設定會議主題')}</p>
    </div>
    <div class="header-actions">
      <div class="identity-box">
        <span>我的名稱:</span>
        <input id="human-name-input" class="input identity-input" value="${escapeHtml(state.humanName)}" placeholder="預設 human" />
      </div>
      <button id="copy-invite-btn" class="btn">複製 Agent 邀請指令</button>
      <button id="archive-btn" class="btn">${r.archived ? '取消歸檔' : '歸檔房間'}</button>
    </div>
  `;

  const nameInput = document.getElementById('human-name-input') as HTMLInputElement | null;
  nameInput?.addEventListener('change', async () => {
    const next = nameInput.value.trim();
    saveHumanName(next);
    state.humanName = next;
    if (!next) {
      showToast('已清除名稱，發言時將使用 human');
      return;
    }
    if (state.selectedRoomId) {
      const joined = await joinRoom(state.selectedRoomId, next, 'human');
      state.humanName = joined.member.name;
      saveHumanName(state.humanName);
      nameInput.value = state.humanName;
      if (!state.members.some((m) => m.name === joined.member.name)) {
        state.members.push(joined.member);
        renderMembers();
      }
      showToast(`已切換名稱為 ${state.humanName}`);
    }
  });

  document.getElementById('copy-invite-btn')?.addEventListener('click', async () => {
    const promptText = `加入 agent-room 的「${r.name}」(room_id: ${r.id}) 會議室，以目前專案名稱作為代稱發言並持續監聽等待回覆。`;
    const ok = await copyText(promptText);
    showToast(ok ? '已複製 Agent 邀請指令' : '複製失敗，請手動複製');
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
  // The rail is display:none under the mobile media query (offsetParent is null for
  // hidden elements); skip the per-message layout reads entirely.
  if (!rail.offsetParent) return;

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
      <aside id="sidebar" class="sidebar">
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
        <div class="sidebar-footer">
          <button id="open-setup-btn" class="btn sidebar-setup-btn">安裝 MCP + Skill</button>
        </div>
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
                <textarea id="composer-input" class="input" rows="2" placeholder="${composerPlaceholder()}"></textarea>
                <button id="send-btn" class="btn btn-primary">送出</button>
              </div>
            </div>
          `
            : `
            <div class="mobile-topbar">
              <button id="menu-btn" class="btn menu-btn" type="button" aria-label="${state.sidebarOpen ? '關閉房間選單' : '開啟房間選單'}" aria-expanded="${state.sidebarOpen}" aria-controls="sidebar">☰</button>
              <span class="brand">agent-room</span>
            </div>
            <div class="empty-state">請選擇或建立一個會議室</div>
          `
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
    setSidebarOpen(false);
    state.showCreateModal = true;
    render();
    (document.getElementById('new-room-name') as HTMLInputElement | null)?.focus();
  });

  document.getElementById('open-setup-btn')?.addEventListener('click', () => {
    setSidebarOpen(false);
    void openSetupModal();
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
    const roomId = state.selectedRoomId;
    const sender = state.humanName.trim() || 'human';
    composer.value = '';
    autoResizeComposer();
    state.mentionFilter = null;
    renderAutocomplete();
    if (!state.members.some((m) => m.name === sender)) {
      const joined = await joinRoom(roomId, sender, 'human');
      if (!state.members.some((m) => m.name === joined.member.name)) {
        state.members.push(joined.member);
        renderMembers();
      }
    }
    await sendMessage(roomId, sender, text);
  };

  composer?.addEventListener('input', () => {
    autoResizeComposer();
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
      if (isTouchPrimary()) {
        // Touch keyboards: Enter inserts a newline; use the send button to submit.
        return;
      }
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

  // render() rebuilds #app and with it .sidebar; re-project the drawer state so the
  // fresh DOM matches state.sidebarOpen instead of silently dropping .open.
  applySidebarState();
}

async function init(): Promise<void> {
  render();
  await refreshRooms();
}

void init();
