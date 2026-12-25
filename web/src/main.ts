import './style.css';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import {
  getLocale,
  LOCALE_OPTIONS,
  setLocale,
  t,
  type Locale,
} from './i18n';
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
    .replace(/```[\s\S]*?```/g, t('codeBlockPreview'))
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

type SetupTab = 'antigravity' | 'codex' | 'dsh' | 'opencode';

let activeSetupInfo: SetupInfo | null = null;
let activeSetupTab: SetupTab = 'antigravity';
let closeSetupModalFn: (() => void) | null = null;

function closeSetupModal(): void {
  if (closeSetupModalFn) {
    closeSetupModalFn();
    return;
  }
  document.getElementById('setup-modal-backdrop')?.remove();
  activeSetupInfo = null;
}

function renderSetupModal(info: SetupInfo, initialTab: SetupTab = 'antigravity'): void {
  closeSetupModal();
  activeSetupInfo = info;
  activeSetupTab = initialTab;
  const mcpJsonText = JSON.stringify(info.mcp_config, null, 2);

  const backdrop = document.createElement('div');
  backdrop.id = 'setup-modal-backdrop';
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="setup-modal-title">
      <div class="modal-head">
        <div>
          <h3 id="setup-modal-title">${escapeHtml(t('setupModalTitle'))}</h3>
          <p class="setup-subtitle" id="setup-modal-subtitle"></p>
        </div>
        <button type="button" id="setup-close-x" class="btn" aria-label="${escapeHtml(t('closeBtn'))}">✕</button>
      </div>

      <div class="setup-tabs" role="tablist" aria-label="${escapeHtml(t('setupTabsAria'))}">
        <button type="button" class="setup-tab" data-tab="antigravity" role="tab">Antigravity</button>
        <button type="button" class="setup-tab" data-tab="codex" role="tab">Codex app / CLI</button>
        <button type="button" class="setup-tab" data-tab="dsh" role="tab">DeepSeek Harness</button>
        <button type="button" class="setup-tab" data-tab="opencode" role="tab">OpenCode</button>
      </div>

      <div class="setup-panel" data-panel="antigravity">
        <section class="setup-section">
          <div class="setup-section-title">${escapeHtml(t('setupAgMethod1Title'))}</div>
          <p class="setup-hint">${t('setupAgMethod1Hint')}</p>
          <pre class="setup-code"><code>${escapeHtml(info.powershell_cmd)}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-ps-cmd-btn" class="btn btn-primary">${escapeHtml(t('copyPsCmdBtn'))}</button>
            <a class="btn btn-link" href="/api/setup/install.ps1" target="_blank" rel="noopener noreferrer">${escapeHtml(t('previewInstallScriptBtn'))}</a>
          </div>
        </section>

        <section class="setup-section">
          <div class="setup-section-title">${escapeHtml(t('setupAgMethod2Title'))}</div>
          <p class="setup-hint">${t('setupAgMethod2Hint')}</p>
          <div class="setup-actions">
            <a class="btn" href="/api/setup/plugin.zip" download="agent-room-plugin.zip">${escapeHtml(t('downloadPluginZipBtn'))}</a>
            <a class="btn btn-link" href="/api/setup/skill.md" download="SKILL.md">${escapeHtml(t('downloadSkillOnlyBtn'))}</a>
          </div>
        </section>

        <details class="setup-details">
          <summary>${escapeHtml(t('setupAgDetailsSummary'))}</summary>
          <div class="setup-details-body">
            <div class="setup-kv">
              <span>MCP URL：<code>${escapeHtml(info.mcp_url)}</code></span>
              <button type="button" class="btn copy-mcp-url-btn">${escapeHtml(t('copyMcpUrlBtn'))}</button>
            </div>
            <div>
              <div class="setup-mini-label">${escapeHtml(t('setupBashInstallLabel'))}</div>
              <pre class="setup-code"><code>${escapeHtml(info.bash_cmd)}</code></pre>
              <button type="button" id="copy-bash-cmd-btn" class="btn">${escapeHtml(t('copyBashCmdBtn'))}</button>
            </div>
            <div>
              <div class="setup-mini-label">${t('setupManualJsonLabel')}</div>
              <pre class="setup-code"><code>${escapeHtml(mcpJsonText)}</code></pre>
              <button type="button" id="copy-mcp-json-btn" class="btn">${escapeHtml(t('copyJsonBtn'))}</button>
            </div>
          </div>
        </details>
      </div>

      <div class="setup-panel" data-panel="codex" style="display:none;">
        <section class="setup-section">
          <div class="setup-section-title">${escapeHtml(t('setupCodexMethod1Title'))}</div>
          <p class="setup-hint">${t('setupCodexMethod1Hint')}</p>
          <pre class="setup-code"><code>${escapeHtml(info.codex_powershell_cmd)}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-codex-ps-cmd-btn" class="btn btn-primary">${escapeHtml(t('copyPsCmdBtn'))}</button>
            <a class="btn btn-link" href="/api/setup/codex/install.ps1" target="_blank" rel="noopener noreferrer">${escapeHtml(t('previewInstallScriptBtn'))}</a>
          </div>
        </section>

        <section class="setup-section">
          <div class="setup-section-title">${escapeHtml(t('setupCodexMethod2Title'))}</div>
          <p class="setup-hint">${t('setupCodexMethod2Hint')}</p>
          <pre class="setup-code"><code>${escapeHtml(info.codex_mcp_toml.trimEnd())}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-codex-toml-btn" class="btn">${escapeHtml(t('copyTomlBtn'))}</button>
            <a class="btn btn-link" href="/api/setup/skill.md" download="SKILL.md">${escapeHtml(t('downloadSkillBtn'))}</a>
          </div>
        </section>

        <details class="setup-details">
          <summary>${escapeHtml(t('setupCodexDetailsSummary'))}</summary>
          <div class="setup-details-body">
            <div class="setup-kv">
              <span>MCP URL：<code>${escapeHtml(info.mcp_url)}</code></span>
              <button type="button" class="btn copy-mcp-url-btn">${escapeHtml(t('copyMcpUrlBtn'))}</button>
            </div>
            <div>
              <div class="setup-mini-label">${escapeHtml(t('setupCodexCliLabel'))}</div>
              <pre class="setup-code"><code>${escapeHtml(info.codex_cli_cmd)}</code></pre>
              <button type="button" id="copy-codex-cli-btn" class="btn">${escapeHtml(t('copyCliCmdBtn'))}</button>
            </div>
            <div>
              <div class="setup-mini-label">${escapeHtml(t('setupBashInstallLabel'))}</div>
              <pre class="setup-code"><code>${escapeHtml(info.codex_bash_cmd)}</code></pre>
              <div class="setup-actions">
                <button type="button" id="copy-codex-bash-cmd-btn" class="btn">${escapeHtml(t('copyBashCmdBtn'))}</button>
                <a class="btn btn-link" href="/api/setup/codex/install.sh" target="_blank" rel="noopener noreferrer">${escapeHtml(t('previewScriptBtn'))}</a>
              </div>
            </div>
            <p class="setup-hint">${t('setupCodexNote')}</p>
          </div>
        </details>
      </div>

      <div class="setup-panel" data-panel="dsh" style="display:none;">
        <section class="setup-section">
          <div class="setup-section-title">${escapeHtml(t('setupDshMethod1Title'))}</div>
          <p class="setup-hint">${t('setupDshMethod1Hint')}</p>
          <pre class="setup-code"><code>${escapeHtml(info.dsh_agent_prompt)}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-dsh-prompt-btn" class="btn btn-primary">${escapeHtml(t('copyAgentPromptBtn'))}</button>
          </div>
        </section>

        <section class="setup-section">
          <div class="setup-section-title">${t('setupDshMethod2Title')}</div>
          <p class="setup-hint">${t('setupDshMethod2Hint')}</p>
          <pre class="setup-code"><code>${escapeHtml(info.dsh_mcp_yaml.trimEnd())}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-dsh-yaml-btn" class="btn">${escapeHtml(t('copyYamlBtn'))}</button>
            <a class="btn btn-link" href="/api/setup/dsh/cordis.patch.yml" download="agent-room.cordis.patch.yml">${escapeHtml(t('downloadPatchBtn'))}</a>
            <a class="btn btn-link" href="/api/setup/skill.md" download="SKILL.md">${escapeHtml(t('downloadSkillBtn'))}</a>
          </div>
        </section>

        <details class="setup-details">
          <summary>${escapeHtml(t('setupDshDetailsSummary'))}</summary>
          <div class="setup-details-body">
            <div class="setup-kv">
              <span>MCP URL：<code>${escapeHtml(info.mcp_url)}</code></span>
              <button type="button" class="btn copy-mcp-url-btn">${escapeHtml(t('copyMcpUrlBtn'))}</button>
            </div>
            <div>
              <div class="setup-mini-label">${escapeHtml(t('setupDshPatchTrialLabel'))}</div>
              <pre class="setup-code"><code>dsh web --patch ./agent-room.cordis.patch.yml</code></pre>
            </div>
            <p class="setup-hint">${t('setupDshNote')}</p>
          </div>
        </details>
      </div>

      <div class="setup-panel" data-panel="opencode" style="display:none;">
        <section class="setup-section">
          <div class="setup-section-title">${escapeHtml(t('setupOpencodeMethod1Title'))}</div>
          <p class="setup-hint">${t('setupOpencodeMethod1Hint')}</p>
          <pre class="setup-code"><code>${escapeHtml(info.opencode_agent_prompt)}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-opencode-prompt-btn" class="btn btn-primary">${escapeHtml(t('copyAgentPromptBtn'))}</button>
          </div>
        </section>

        <section class="setup-section">
          <div class="setup-section-title">${t('setupOpencodeMethod2Title')}</div>
          <p class="setup-hint">${t('setupOpencodeMethod2Hint')}</p>
          <pre class="setup-code"><code>${escapeHtml(info.opencode_mcp_json.trimEnd())}</code></pre>
          <div class="setup-actions">
            <button type="button" id="copy-opencode-json-btn" class="btn">${escapeHtml(t('copyJsonConfigBtn'))}</button>
            <a class="btn btn-link" href="/api/setup/skill.md" download="SKILL.md">${escapeHtml(t('downloadSkillBtn'))}</a>
          </div>
        </section>

        <details class="setup-details">
          <summary>${escapeHtml(t('setupOpencodeDetailsSummary'))}</summary>
          <div class="setup-details-body">
            <div class="setup-kv">
              <span>MCP URL：<code>${escapeHtml(info.mcp_url)}</code></span>
              <button type="button" class="btn copy-mcp-url-btn">${escapeHtml(t('copyMcpUrlBtn'))}</button>
            </div>
            <div>
              <div class="setup-mini-label">${escapeHtml(t('setupOpencodeCliLabel'))}</div>
              <pre class="setup-code"><code>${escapeHtml(info.opencode_cli_cmd)}</code></pre>
              <button type="button" id="copy-opencode-cli-btn" class="btn">${escapeHtml(t('copyCliCmdBtn'))}</button>
            </div>
            <p class="setup-hint">${t('setupOpencodeNote')}</p>
          </div>
        </details>
      </div>

      <div class="modal-actions">
        <button type="button" id="setup-close-btn" class="btn">${escapeHtml(t('closeBtn'))}</button>
      </div>
    </div>
  `;

  const subtitleEl = backdrop.querySelector('#setup-modal-subtitle');
  const setTab = (tab: SetupTab) => {
    activeSetupTab = tab;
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
        subtitleEl.innerHTML = t('setupSubtitleAntigravity');
      } else if (tab === 'codex') {
        subtitleEl.innerHTML = t('setupSubtitleCodex');
      } else if (tab === 'dsh') {
        subtitleEl.innerHTML = t('setupSubtitleDsh');
      } else {
        subtitleEl.innerHTML = t('setupSubtitleOpencode');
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
    closeSetupModalFn = null;
    activeSetupInfo = null;
  };
  closeSetupModalFn = close;

  window.addEventListener('keydown', onKeyDown);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.querySelector('#setup-close-x')?.addEventListener('click', close);
  backdrop.querySelector('#setup-close-btn')?.addEventListener('click', close);

  backdrop.querySelectorAll('.copy-mcp-url-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await copyText(info.mcp_url);
      showToast(ok ? t('copiedMcpUrlToast') : t('copyFailedSelectToast'));
    });
  });
  backdrop.querySelector('#copy-ps-cmd-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.powershell_cmd);
    showToast(ok ? t('copiedPsCmdToast') : t('copyFailedSelectToast'));
  });
  backdrop.querySelector('#copy-bash-cmd-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.bash_cmd);
    showToast(ok ? t('copiedBashCmdToast') : t('copyFailedSelectToast'));
  });
  backdrop.querySelector('#copy-mcp-json-btn')?.addEventListener('click', async () => {
    const ok = await copyText(mcpJsonText);
    showToast(ok ? t('copiedMcpJsonToast') : t('copyFailedSelectToast'));
  });
  backdrop.querySelector('#copy-codex-ps-cmd-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.codex_powershell_cmd);
    showToast(ok ? t('copiedCodexPsCmdToast') : t('copyFailedSelectToast'));
  });
  backdrop.querySelector('#copy-codex-toml-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.codex_mcp_toml);
    showToast(ok ? t('copiedCodexTomlToast') : t('copyFailedSelectToast'));
  });
  backdrop.querySelector('#copy-codex-cli-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.codex_cli_cmd);
    showToast(ok ? t('copiedCodexCliToast') : t('copyFailedSelectToast'));
  });
  backdrop.querySelector('#copy-codex-bash-cmd-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.codex_bash_cmd);
    showToast(ok ? t('copiedCodexBashCmdToast') : t('copyFailedSelectToast'));
  });
  backdrop.querySelector('#copy-dsh-prompt-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.dsh_agent_prompt);
    showToast(ok ? t('copiedDshPromptToast') : t('copyFailedSelectToast'));
  });
  backdrop.querySelector('#copy-dsh-yaml-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.dsh_mcp_yaml);
    showToast(ok ? t('copiedDshYamlToast') : t('copyFailedSelectToast'));
  });
  backdrop.querySelector('#copy-opencode-prompt-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.opencode_agent_prompt);
    showToast(ok ? t('copiedOpencodePromptToast') : t('copyFailedSelectToast'));
  });
  backdrop.querySelector('#copy-opencode-json-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.opencode_mcp_json);
    showToast(ok ? t('copiedOpencodeJsonToast') : t('copyFailedSelectToast'));
  });
  backdrop.querySelector('#copy-opencode-cli-btn')?.addEventListener('click', async () => {
    const ok = await copyText(info.opencode_cli_cmd);
    showToast(ok ? t('copiedOpencodeCliToast') : t('copyFailedSelectToast'));
  });

  document.body.appendChild(backdrop);
}

async function openSetupModal(): Promise<void> {
  try {
    const info = await getSetupInfo();
    renderSetupModal(info);
  } catch (err) {
    const msg = err instanceof Error ? err.message : t('setupLoadErrorFallback');
    showToast(t('setupLoadErrorToast', { msg }));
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
    ? t('composerPlaceholderTouch')
    : t('composerPlaceholderDesktop');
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
    btn.setAttribute('aria-label', open ? t('closeSidebarAria') : t('openSidebarAria'));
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
    container.innerHTML = `<div class="empty-state">${escapeHtml(t('noRoomsFound'))}</div>`;
    return;
  }
  container.innerHTML = state.rooms
    .map(
      (r) => `
      <div class="room-item ${r.id === state.selectedRoomId ? 'active' : ''}" data-room-id="${escapeHtml(r.id)}">
        <div class="room-item-title">
          <span>${escapeHtml(r.name)}</span>
          ${r.archived ? `<span class="badge">${escapeHtml(t('archivedBadge'))}</span>` : ''}
        </div>
        <div class="room-item-topic">${escapeHtml(r.topic || t('noTopicShort'))}</div>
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
    `<span style="color:var(--muted)">${escapeHtml(t('membersLabel', { count: state.members.length }))}</span>` +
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
    <button id="menu-btn" class="btn menu-btn" type="button" aria-label="${escapeHtml(state.sidebarOpen ? t('closeSidebarAria') : t('openSidebarAria'))}" aria-expanded="${state.sidebarOpen}" aria-controls="sidebar">☰</button>
    <div class="room-meta">
      <h2>${escapeHtml(r.name)} <span class="badge">#${escapeHtml(r.id)}</span></h2>
      <p>${escapeHtml(r.topic || t('noTopicLong'))}</p>
    </div>
    <div class="header-actions">
      <div class="identity-box">
        <span>${escapeHtml(t('myNameLabel'))}</span>
        <input id="human-name-input" class="input identity-input" value="${escapeHtml(state.humanName)}" placeholder="${escapeHtml(t('myNamePlaceholder'))}" />
      </div>
      <button id="copy-invite-btn" class="btn">${escapeHtml(t('copyInviteBtn'))}</button>
      <button id="archive-btn" class="btn">${escapeHtml(r.archived ? t('unarchiveBtn') : t('archiveBtn'))}</button>
    </div>
  `;

  const nameInput = document.getElementById('human-name-input') as HTMLInputElement | null;
  nameInput?.addEventListener('change', async () => {
    const next = nameInput.value.trim();
    saveHumanName(next);
    state.humanName = next;
    if (!next) {
      showToast(t('nameClearedToast'));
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
      showToast(t('nameSwitchedToast', { name: state.humanName }));
    }
  });

  document.getElementById('copy-invite-btn')?.addEventListener('click', async () => {
    const promptText = t('invitePrompt', { name: r.name, id: r.id });
    const ok = await copyText(promptText);
    showToast(ok ? t('inviteCopiedToast') : t('copyFailedManualToast'));
  });

  document.getElementById('archive-btn')?.addEventListener('click', async () => {
    await updateRoom(r.id, { archived: !r.archived });
    showToast(r.archived ? t('unarchivedToast') : t('archivedToast'));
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
      return `<button type="button" class="dot-item" data-msg-id="${m.id}" data-sender="${escapeHtml(m.sender)}" data-preview="${escapeHtml(preview)}" style="--dot-color:${theme.accent};" aria-label="${escapeHtml(t('jumpToMessageAria', { id: m.id, sender: m.sender }))}"></button>`;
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
      tooltip.innerHTML = `<span class="dot-tooltip-sender" style="color:${dotColor};">${escapeHtml(sender)}</span> <span class="dot-tooltip-id">#${escapeHtml(id)}</span><div class="dot-tooltip-preview">${escapeHtml(preview || t('emptyMessagePreview'))}</div>`;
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
    list.innerHTML = `<div class="empty-state">${escapeHtml(t('noMessages'))}</div>`;
    renderDotRail(colorMap);
    return;
  }

  const humanSet = new Set(state.members.filter((m) => m.role === 'human').map((m) => m.name));
  list.innerHTML = state.messages
    .map((m) => {
      const isHuman = humanSet.has(m.sender);
      const isSelf = m.sender === state.humanName;
      const theme = getSenderTheme(m.sender, colorMap);
      const timeStr = new Date(m.created_at).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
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

  const prevComposerValue =
    (document.getElementById('composer-input') as HTMLTextAreaElement | null)?.value ?? '';
  const currentLocale = getLocale();
  const localeOptionsHtml = LOCALE_OPTIONS.map(
    (opt) =>
      `<option value="${opt.value}"${opt.value === currentLocale ? ' selected' : ''}>${escapeHtml(opt.label)}</option>`
  ).join('');

  app.innerHTML = `
    <div class="layout">
      <aside id="sidebar" class="sidebar">
        <div class="sidebar-header">
          <span class="brand">agent-room</span>
          <button id="new-room-btn" class="btn btn-primary">${escapeHtml(t('newRoomBtn'))}</button>
        </div>
        <div class="sidebar-controls">
          <input id="search-input" class="input" placeholder="${escapeHtml(t('searchPlaceholder'))}" value="${escapeHtml(state.searchQuery)}" />
          <label class="checkbox-row">
            <input id="archived-toggle" type="checkbox" ${state.includeArchived ? 'checked' : ''} />
            ${escapeHtml(t('showArchived'))}
          </label>
        </div>
        <div id="room-list" class="room-list"></div>
        <div class="sidebar-footer">
          <button id="open-setup-btn" class="btn sidebar-setup-btn">${escapeHtml(t('openSetupBtn'))}</button>
          <select id="lang-select" class="input lang-select" aria-label="${escapeHtml(t('languageLabel'))}">
            ${localeOptionsHtml}
          </select>
        </div>
      </aside>
      <main class="main">
        ${
          state.activeRoom
            ? `
            <div id="main-header" class="main-header"></div>
            <div id="members-bar" class="members-bar"></div>
            <div class="messages-stage">
              <nav id="dot-rail" class="dot-rail" aria-label="${escapeHtml(t('dotRailAria'))}"></nav>
              <div id="dot-tooltip" class="dot-tooltip" style="display:none;"></div>
              <div id="messages-list" class="messages"></div>
            </div>
            <div class="composer-wrap">
              <div id="mention-autocomplete" class="autocomplete" style="display:none;"></div>
              <div class="composer">
                <textarea id="composer-input" class="input" rows="2" placeholder="${escapeHtml(composerPlaceholder())}"></textarea>
                <button id="send-btn" class="btn btn-primary">${escapeHtml(t('sendBtn'))}</button>
              </div>
            </div>
          `
            : `
            <div class="mobile-topbar">
              <button id="menu-btn" class="btn menu-btn" type="button" aria-label="${escapeHtml(state.sidebarOpen ? t('closeSidebarAria') : t('openSidebarAria'))}" aria-expanded="${state.sidebarOpen}" aria-controls="sidebar">☰</button>
              <span class="brand">agent-room</span>
            </div>
            <div class="empty-state">${escapeHtml(t('selectOrCreateRoom'))}</div>
          `
        }
      </main>
    </div>
    ${
      state.showCreateModal
        ? `
        <div id="modal-backdrop" class="modal-backdrop">
          <form id="create-room-form" class="modal">
            <h3>${escapeHtml(t('createRoomTitle'))}</h3>
            <input id="new-room-name" class="input" placeholder="${escapeHtml(t('roomNamePlaceholder'))}" required />
            <input id="new-room-topic" class="input" placeholder="${escapeHtml(t('roomTopicPlaceholder'))}" />
            <div class="modal-actions">
              <button type="button" id="cancel-modal-btn" class="btn">${escapeHtml(t('cancelBtn'))}</button>
              <button type="submit" class="btn btn-primary">${escapeHtml(t('createAndEnterBtn'))}</button>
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

  document.getElementById('lang-select')?.addEventListener('change', (e) => {
    const next = (e.target as HTMLSelectElement).value as Locale;
    setLocale(next);
    const setupInfo = activeSetupInfo;
    const setupTab = activeSetupTab;
    render();
    if (setupInfo) {
      renderSetupModal(setupInfo, setupTab);
    }
  });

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
  if (composer && prevComposerValue) {
    composer.value = prevComposerValue;
    autoResizeComposer();
  }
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
