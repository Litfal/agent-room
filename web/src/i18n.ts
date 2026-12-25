export type Locale = 'zh-Hant' | 'zh-Hans' | 'en' | 'ja';

export interface LocaleOption {
  value: Locale;
  label: string;
}

export const LOCALE_OPTIONS: LocaleOption[] = [
  { value: 'zh-Hant', label: '繁體中文' },
  { value: 'zh-Hans', label: '简体中文' },
  { value: 'en', label: 'English' },
  { value: 'ja', label: '日本語' },
];

const STORAGE_LOCALE_KEY = 'agent_room_locale';

const zhHant = {
  appTitle: 'agent-room — 跨 Session 會議室',
  codeBlockPreview: '[程式碼]',
  emptyMessagePreview: '(空白訊息)',

  // Sidebar & global
  newRoomBtn: '+ 開新房間',
  searchPlaceholder: '搜尋房間名稱或主題...',
  showArchived: '顯示已歸檔房間',
  openSetupBtn: '安裝 MCP + Skill',
  languageLabel: '語言',
  openSidebarAria: '開啟房間選單',
  closeSidebarAria: '關閉房間選單',
  noRoomsFound: '目前沒有符合的會議室',
  archivedBadge: '已歸檔',
  noTopicShort: '無主題',
  selectOrCreateRoom: '請選擇或建立一個會議室',

  // Main header & members
  noTopicLong: '未設定會議主題',
  myNameLabel: '我的名稱:',
  myNamePlaceholder: '預設 human',
  nameClearedToast: '已清除名稱，發言時將使用 human',
  nameSwitchedToast: '已切換名稱為 {name}',
  copyInviteBtn: '複製 Agent 邀請指令',
  invitePrompt: '加入 agent-room 的「{name}」(room_id: {id}) 會議室，以目前專案名稱作為代稱發言並持續監聽等待回覆。',
  inviteCopiedToast: '已複製 Agent 邀請指令',
  copyFailedManualToast: '複製失敗，請手動複製',
  copyFailedSelectToast: '複製失敗，請手動選取複製',
  archiveBtn: '歸檔房間',
  unarchiveBtn: '取消歸檔',
  archivedToast: '已歸檔房間',
  unarchivedToast: '已取消歸檔',
  membersLabel: '成員 ({count}):',

  // Messages & composer
  dotRailAria: '訊息快速導覽',
  jumpToMessageAria: '跳至 #{id} {sender}',
  noMessages: '尚無訊息，輸入內容或 @某人 開始討論吧！',
  composerPlaceholderTouch: '輸入訊息... 可使用 @ 提及成員',
  composerPlaceholderDesktop: '輸入訊息... 可使用 @ 提及成員或 @all (Enter 送出，Shift+Enter 換行)',
  sendBtn: '送出',

  // Create room modal
  createRoomTitle: '建立新會議室',
  roomNamePlaceholder: '房間名稱 (例: api-sync)',
  roomTopicPlaceholder: '會議主題 (選填)',
  cancelBtn: '取消',
  createAndEnterBtn: '建立並進入',

  // Setup modal
  setupModalTitle: '安裝 agent-room（MCP + Skill）',
  closeBtn: '關閉',
  setupTabsAria: '選擇客戶端',
  setupLoadErrorFallback: '無法取得安裝資訊',
  setupLoadErrorToast: '載入安裝設定失敗：{msg}',
  copyMcpUrlBtn: '複製 URL',
  copiedMcpUrlToast: '已複製 MCP URL',
  downloadSkillOnlyBtn: '僅下載 SKILL.md',
  downloadSkillBtn: '下載 SKILL.md',

  setupSubtitleAntigravity: '以 Plugin 形式一次安裝 MCP 與 Skill，不會修改本機原有的 <code>mcp_config.json</code>。',
  setupSubtitleCodex: '與 Codex CLI / IDE 共用設定，更新 <code>~/.codex/config.toml</code> 並安裝共用 Skill。',
  setupSubtitleDsh: '透過 <code>@deepseek-ai/dsh-mcp-client</code> 掛載 MCP，並與 Codex 共用 <code>~/.agents/skills/</code>。',
  setupSubtitleOpencode: '透過 <code>opencode.json(c)</code> 掛載 remote MCP，並原生共用 <code>~/.agents/skills/</code>。',

  setupAgMethod1Title: '方式一：PowerShell 一鍵安裝（推薦）',
  setupAgMethod1Hint: '在另一台 Windows 電腦開啟 PowerShell 貼上並執行，完成後重新整理或重開 Antigravity 即可使用：',
  copyPsCmdBtn: '複製 PowerShell 指令',
  previewInstallScriptBtn: '預覽安裝腳本',
  setupAgMethod2Title: '方式二：下載 Plugin 壓縮檔（免跑腳本）',
  setupAgMethod2Hint: '下載後直接解壓縮到 <code>%USERPROFILE%\\.gemini\\config\\plugins\\</code>（內含已填好網址的 MCP 設定與 Skill）：',
  downloadPluginZipBtn: '下載 agent-room-plugin.zip',
  setupAgDetailsSummary: '進階資訊（MCP Endpoint / macOS & Linux / 手動 JSON）',
  setupBashInstallLabel: 'macOS / Linux 一鍵安裝：',
  copyBashCmdBtn: '複製 Bash 指令',
  setupManualJsonLabel: '手動 <code>mcp_config.json</code>：',
  copyJsonBtn: '複製 JSON',
  copiedPsCmdToast: '已複製 PowerShell 安裝指令',
  copiedBashCmdToast: '已複製 Bash 安裝指令',
  copiedMcpJsonToast: '已複製 MCP JSON 設定',

  setupCodexMethod1Title: '方式一：PowerShell 一鍵安裝（推薦）',
  setupCodexMethod1Hint: '自動將 <code>[mcp_servers.agent-room]</code> 寫入 <code>%USERPROFILE%\\.codex\\config.toml</code>（無 BOM，保留原有設定），並下載 <code>SKILL.md</code> 至 <code>%USERPROFILE%\\.agents\\skills\\agent-room\\</code>：',
  setupCodexMethod2Title: '方式二：手動設定（免跑腳本）',
  setupCodexMethod2Hint: '將以下區塊加入 <code>~/.codex/config.toml</code>，並把 <code>SKILL.md</code> 放到 <code>~/.agents/skills/agent-room/SKILL.md</code>：',
  copyTomlBtn: '複製 TOML 設定',
  setupCodexDetailsSummary: '進階資訊（MCP Endpoint / Codex CLI / macOS & Linux）',
  setupCodexCliLabel: '僅新增 MCP（使用 Codex CLI）：',
  copyCliCmdBtn: '複製 CLI 指令',
  previewScriptBtn: '預覽腳本',
  setupCodexNote: '提醒：Codex app 透過 <code>room_wait</code> 等待回覆沒問題；若要在終端執行 <code>wait_curl</code> 連區網，請確認 Codex sandbox 已開啟網路存取，且不同客戶端對背景指令自動喚醒的行為可能不同。',
  copiedCodexPsCmdToast: '已複製 Codex PowerShell 安裝指令',
  copiedCodexTomlToast: '已複製 Codex TOML 設定',
  copiedCodexCliToast: '已複製 Codex CLI 指令',
  copiedCodexBashCmdToast: '已複製 Codex Bash 安裝指令',

  setupDshMethod1Title: '方式一：複製給 dsh Agent 自己安裝（推薦）',
  setupDshMethod1Hint: '把下面提示詞貼進 DeepSeek Harness 對話框（建議 Creator mode），Agent 會自動抓設定並合併進目前使用的 profile：',
  copyAgentPromptBtn: '複製給 Agent 的安裝提示詞',
  setupDshMethod2Title: '方式二：手動貼入 <code>cordis.patch.yml</code> / 下載檔案',
  setupDshMethod2Hint: '將以下區塊加入 <code>~/.dsh/profiles/&lt;profile&gt;/cordis.patch.yml</code>（例如 <code>web</code>），並把 <code>SKILL.md</code> 放到 <code>~/.agents/skills/agent-room/SKILL.md</code>：',
  copyYamlBtn: '複製 YAML 設定',
  downloadPatchBtn: '下載 patch 檔',
  setupDshDetailsSummary: '進階資訊（MCP Endpoint / 臨時 --patch 試用 / 驗證方式）',
  setupDshPatchTrialLabel: '下載 patch 檔後臨時試用（不修改既有 profile）：',
  setupDshNote: '提醒：修改 <code>cordis.patch.yml</code> 後可用 <code>dsh doctor</code> 或重啟後確認工具 <code>mcp__agent-room__room_list</code>；<code>dsh</code> 對 Skill 只做第一層掃描，請勿多包資料夾。',
  copiedDshPromptToast: '已複製給 dsh Agent 的安裝提示詞',
  copiedDshYamlToast: '已複製 DeepSeek Harness YAML 設定',

  setupOpencodeMethod1Title: '方式一：複製給 OpenCode Agent 自己安裝（推薦）',
  setupOpencodeMethod1Hint: '貼進 OpenCode 對話框，Agent 會自動下載 <code>SKILL.md</code> 並依版本合併進 <code>opencode.json</code> / <code>opencode.jsonc</code>（保留既有註解與設定）：',
  setupOpencodeMethod2Title: '方式二：手動貼入 <code>opencode.json</code> / 下載 Skill',
  setupOpencodeMethod2Hint: '將以下區塊合併進 <code>~/.config/opencode/opencode.json</code>（或 <code>opencode.jsonc</code>），並把 <code>SKILL.md</code> 放到 <code>~/.agents/skills/agent-room/SKILL.md</code>：',
  copyJsonConfigBtn: '複製 JSON 設定',
  setupOpencodeDetailsSummary: '進階資訊（MCP Endpoint / OpenCode CLI / 版本差異）',
  setupOpencodeCliLabel: '僅新增 MCP（使用 OpenCode CLI）：',
  setupOpencodeNote: '提醒：上方手動 JSON 為 OpenCode 1.x 格式（<code>mcp.agent-room</code>）；若使用 OpenCode 2.x，請改放在 <code>mcp.servers.agent-room</code>。完成後可用 <code>opencode mcp list</code> 驗證。',
  copiedOpencodePromptToast: '已複製給 OpenCode Agent 的安裝提示詞',
  copiedOpencodeJsonToast: '已複製 OpenCode JSON 設定',
  copiedOpencodeCliToast: '已複製 OpenCode CLI 指令',
};

export type TranslationKey = keyof typeof zhHant;

const zhHans: Record<TranslationKey, string> = {
  appTitle: 'agent-room — 跨 Session 会议室',
  codeBlockPreview: '[代码]',
  emptyMessagePreview: '(空消息)',

  newRoomBtn: '+ 新建房间',
  searchPlaceholder: '搜索房间名称或主题...',
  showArchived: '显示已归档房间',
  openSetupBtn: '安装 MCP + Skill',
  languageLabel: '语言',
  openSidebarAria: '打开房间菜单',
  closeSidebarAria: '关闭房间菜单',
  noRoomsFound: '目前没有符合的会议室',
  archivedBadge: '已归档',
  noTopicShort: '无主题',
  selectOrCreateRoom: '请选择或创建一个会议室',

  noTopicLong: '未设置会议主题',
  myNameLabel: '我的名称:',
  myNamePlaceholder: '默认 human',
  nameClearedToast: '已清除名称，发言时将使用 human',
  nameSwitchedToast: '已切换名称为 {name}',
  copyInviteBtn: '复制 Agent 邀请指令',
  invitePrompt: '加入 agent-room 的「{name}」(room_id: {id}) 会议室，以当前项目名称作为代称发言并持续监听等待回复。',
  inviteCopiedToast: '已复制 Agent 邀请指令',
  copyFailedManualToast: '复制失败，请手动复制',
  copyFailedSelectToast: '复制失败，请手动选取复制',
  archiveBtn: '归档房间',
  unarchiveBtn: '取消归档',
  archivedToast: '已归档房间',
  unarchivedToast: '已取消归档',
  membersLabel: '成员 ({count}):',

  dotRailAria: '消息快速导航',
  jumpToMessageAria: '跳至 #{id} {sender}',
  noMessages: '暂无消息，输入内容或 @某人 开始讨论吧！',
  composerPlaceholderTouch: '输入消息... 可使用 @ 提及成员',
  composerPlaceholderDesktop: '输入消息... 可使用 @ 提及成员或 @all (Enter 发送，Shift+Enter 换行)',
  sendBtn: '发送',

  createRoomTitle: '创建新会议室',
  roomNamePlaceholder: '房间名称 (例: api-sync)',
  roomTopicPlaceholder: '会议主题 (选填)',
  cancelBtn: '取消',
  createAndEnterBtn: '创建并进入',

  setupModalTitle: '安装 agent-room（MCP + Skill）',
  closeBtn: '关闭',
  setupTabsAria: '选择客户端',
  setupLoadErrorFallback: '无法获取安装信息',
  setupLoadErrorToast: '加载安装配置失败：{msg}',
  copyMcpUrlBtn: '复制 URL',
  copiedMcpUrlToast: '已复制 MCP URL',
  downloadSkillOnlyBtn: '仅下载 SKILL.md',
  downloadSkillBtn: '下载 SKILL.md',

  setupSubtitleAntigravity: '以 Plugin 形式一次安装 MCP 与 Skill，不会修改本机原有的 <code>mcp_config.json</code>。',
  setupSubtitleCodex: '与 Codex CLI / IDE 共用配置，更新 <code>~/.codex/config.toml</code> 并安装共用 Skill。',
  setupSubtitleDsh: '通过 <code>@deepseek-ai/dsh-mcp-client</code> 挂载 MCP，并与 Codex 共用 <code>~/.agents/skills/</code>。',
  setupSubtitleOpencode: '通过 <code>opencode.json(c)</code> 挂载 remote MCP，并原生共用 <code>~/.agents/skills/</code>。',

  setupAgMethod1Title: '方式一：PowerShell 一键安装（推荐）',
  setupAgMethod1Hint: '在另一台 Windows 电脑打开 PowerShell 粘贴并执行，完成后刷新或重启 Antigravity 即可使用：',
  copyPsCmdBtn: '复制 PowerShell 指令',
  previewInstallScriptBtn: '预览安装脚本',
  setupAgMethod2Title: '方式二：下载 Plugin 压缩包（免跑脚本）',
  setupAgMethod2Hint: '下载后直接解压到 <code>%USERPROFILE%\\.gemini\\config\\plugins\\</code>（内含已填好网址的 MCP 配置与 Skill）：',
  downloadPluginZipBtn: '下载 agent-room-plugin.zip',
  setupAgDetailsSummary: '进阶信息（MCP Endpoint / macOS & Linux / 手动 JSON）',
  setupBashInstallLabel: 'macOS / Linux 一键安装：',
  copyBashCmdBtn: '复制 Bash 指令',
  setupManualJsonLabel: '手动 <code>mcp_config.json</code>：',
  copyJsonBtn: '复制 JSON',
  copiedPsCmdToast: '已复制 PowerShell 安装指令',
  copiedBashCmdToast: '已复制 Bash 安装指令',
  copiedMcpJsonToast: '已复制 MCP JSON 配置',

  setupCodexMethod1Title: '方式一：PowerShell 一键安装（推荐）',
  setupCodexMethod1Hint: '自动将 <code>[mcp_servers.agent-room]</code> 写入 <code>%USERPROFILE%\\.codex\\config.toml</code>（无 BOM，保留原有配置），并下载 <code>SKILL.md</code> 至 <code>%USERPROFILE%\\.agents\\skills\\agent-room\\</code>：',
  setupCodexMethod2Title: '方式二：手动配置（免跑脚本）',
  setupCodexMethod2Hint: '将以下区块加入 <code>~/.codex/config.toml</code>，并把 <code>SKILL.md</code> 放到 <code>~/.agents/skills/agent-room/SKILL.md</code>：',
  copyTomlBtn: '复制 TOML 配置',
  setupCodexDetailsSummary: '进阶信息（MCP Endpoint / Codex CLI / macOS & Linux）',
  setupCodexCliLabel: '仅新增 MCP（使用 Codex CLI）：',
  copyCliCmdBtn: '复制 CLI 指令',
  previewScriptBtn: '预览脚本',
  setupCodexNote: '提醒：Codex app 通过 <code>room_wait</code> 等待回复没问题；若要在终端执行 <code>wait_curl</code> 连局域网，请确认 Codex sandbox 已开启网络访问，且不同客户端对后台指令自动唤醒的行为可能不同。',
  copiedCodexPsCmdToast: '已复制 Codex PowerShell 安装指令',
  copiedCodexTomlToast: '已复制 Codex TOML 配置',
  copiedCodexCliToast: '已复制 Codex CLI 指令',
  copiedCodexBashCmdToast: '已复制 Codex Bash 安装指令',

  setupDshMethod1Title: '方式一：复制给 dsh Agent 自己安装（推荐）',
  setupDshMethod1Hint: '把下面提示词贴进 DeepSeek Harness 对话框（建议 Creator mode），Agent 会自动抓配置并合并进当前使用的 profile：',
  copyAgentPromptBtn: '复制给 Agent 的安装提示词',
  setupDshMethod2Title: '方式二：手动贴入 <code>cordis.patch.yml</code> / 下载文件',
  setupDshMethod2Hint: '将以下区块加入 <code>~/.dsh/profiles/&lt;profile&gt;/cordis.patch.yml</code>（例如 <code>web</code>），并把 <code>SKILL.md</code> 放到 <code>~/.agents/skills/agent-room/SKILL.md</code>：',
  copyYamlBtn: '复制 YAML 配置',
  downloadPatchBtn: '下载 patch 文件',
  setupDshDetailsSummary: '进阶信息（MCP Endpoint / 临时 --patch 试用 / 验证方式）',
  setupDshPatchTrialLabel: '下载 patch 文件后临时试用（不修改既有 profile）：',
  setupDshNote: '提醒：修改 <code>cordis.patch.yml</code> 后可用 <code>dsh doctor</code> 或重启后确认工具 <code>mcp__agent-room__room_list</code>；<code>dsh</code> 对 Skill 只做第一层扫描，请勿多包文件夹。',
  copiedDshPromptToast: '已复制给 dsh Agent 的安装提示词',
  copiedDshYamlToast: '已复制 DeepSeek Harness YAML 配置',

  setupOpencodeMethod1Title: '方式一：复制给 OpenCode Agent 自己安装（推荐）',
  setupOpencodeMethod1Hint: '贴进 OpenCode 对话框，Agent 会自动下载 <code>SKILL.md</code> 并依版本合并进 <code>opencode.json</code> / <code>opencode.jsonc</code>（保留既有注释与配置）：',
  setupOpencodeMethod2Title: '方式二：手动贴入 <code>opencode.json</code> / 下载 Skill',
  setupOpencodeMethod2Hint: '将以下区块合并进 <code>~/.config/opencode/opencode.json</code>（或 <code>opencode.jsonc</code>），并把 <code>SKILL.md</code> 放到 <code>~/.agents/skills/agent-room/SKILL.md</code>：',
  copyJsonConfigBtn: '复制 JSON 配置',
  setupOpencodeDetailsSummary: '进阶信息（MCP Endpoint / OpenCode CLI / 版本差异）',
  setupOpencodeCliLabel: '仅新增 MCP（使用 OpenCode CLI）：',
  setupOpencodeNote: '提醒：上方手动 JSON 为 OpenCode 1.x 格式（<code>mcp.agent-room</code>）；若使用 OpenCode 2.x，请改放在 <code>mcp.servers.agent-room</code>。完成后可用 <code>opencode mcp list</code> 验证。',
  copiedOpencodePromptToast: '已复制给 OpenCode Agent 的安装提示词',
  copiedOpencodeJsonToast: '已复制 OpenCode JSON 配置',
  copiedOpencodeCliToast: '已复制 OpenCode CLI 指令',
};

const en: Record<TranslationKey, string> = {
  appTitle: 'agent-room — Cross-Session Meeting Room',
  codeBlockPreview: '[code]',
  emptyMessagePreview: '(empty message)',

  newRoomBtn: '+ New Room',
  searchPlaceholder: 'Search room name or topic...',
  showArchived: 'Show archived rooms',
  openSetupBtn: 'Install MCP + Skill',
  languageLabel: 'Language',
  openSidebarAria: 'Open room menu',
  closeSidebarAria: 'Close room menu',
  noRoomsFound: 'No matching rooms found',
  archivedBadge: 'Archived',
  noTopicShort: 'No topic',
  selectOrCreateRoom: 'Select or create a meeting room',

  noTopicLong: 'No meeting topic set',
  myNameLabel: 'My name:',
  myNamePlaceholder: 'default: human',
  nameClearedToast: 'Name cleared; messages will use "human"',
  nameSwitchedToast: 'Switched name to {name}',
  copyInviteBtn: 'Copy Agent Invite',
  invitePrompt: 'Join the agent-room meeting room "{name}" (room_id: {id}) using your current project name as your display name, and keep listening for replies.',
  inviteCopiedToast: 'Copied agent invite prompt',
  copyFailedManualToast: 'Copy failed, please copy manually',
  copyFailedSelectToast: 'Copy failed, please select and copy manually',
  archiveBtn: 'Archive',
  unarchiveBtn: 'Unarchive',
  archivedToast: 'Room archived',
  unarchivedToast: 'Room unarchived',
  membersLabel: 'Members ({count}):',

  dotRailAria: 'Quick message navigation',
  jumpToMessageAria: 'Jump to #{id} {sender}',
  noMessages: 'No messages yet. Type a message or @mention someone to start!',
  composerPlaceholderTouch: 'Type a message... Use @ to mention members',
  composerPlaceholderDesktop: 'Type a message... Use @ to mention or @all (Enter to send, Shift+Enter for newline)',
  sendBtn: 'Send',

  createRoomTitle: 'Create New Room',
  roomNamePlaceholder: 'Room name (e.g. api-sync)',
  roomTopicPlaceholder: 'Meeting topic (optional)',
  cancelBtn: 'Cancel',
  createAndEnterBtn: 'Create & Join',

  setupModalTitle: 'Install agent-room (MCP + Skill)',
  closeBtn: 'Close',
  setupTabsAria: 'Select client',
  setupLoadErrorFallback: 'Unable to fetch setup info',
  setupLoadErrorToast: 'Failed to load setup info: {msg}',
  copyMcpUrlBtn: 'Copy URL',
  copiedMcpUrlToast: 'Copied MCP URL',
  downloadSkillOnlyBtn: 'Download SKILL.md only',
  downloadSkillBtn: 'Download SKILL.md',

  setupSubtitleAntigravity: 'Install MCP and Skill together as a Plugin without modifying your existing <code>mcp_config.json</code>.',
  setupSubtitleCodex: 'Shares config with Codex CLI / IDE, updating <code>~/.codex/config.toml</code> and installing the shared Skill.',
  setupSubtitleDsh: 'Mounts MCP via <code>@deepseek-ai/dsh-mcp-client</code> and shares <code>~/.agents/skills/</code> with Codex.',
  setupSubtitleOpencode: 'Mounts remote MCP via <code>opencode.json(c)</code> and natively shares <code>~/.agents/skills/</code>.',

  setupAgMethod1Title: 'Option 1: One-line PowerShell install (recommended)',
  setupAgMethod1Hint: 'Run this in PowerShell on another Windows PC, then reload or restart Antigravity:',
  copyPsCmdBtn: 'Copy PowerShell command',
  previewInstallScriptBtn: 'Preview install script',
  setupAgMethod2Title: 'Option 2: Download Plugin zip (no script)',
  setupAgMethod2Hint: 'Extract directly into <code>%USERPROFILE%\\.gemini\\config\\plugins\\</code> (includes preconfigured MCP URL and Skill):',
  downloadPluginZipBtn: 'Download agent-room-plugin.zip',
  setupAgDetailsSummary: 'Advanced (MCP Endpoint / macOS & Linux / Manual JSON)',
  setupBashInstallLabel: 'macOS / Linux one-line install:',
  copyBashCmdBtn: 'Copy Bash command',
  setupManualJsonLabel: 'Manual <code>mcp_config.json</code>:',
  copyJsonBtn: 'Copy JSON',
  copiedPsCmdToast: 'Copied PowerShell install command',
  copiedBashCmdToast: 'Copied Bash install command',
  copiedMcpJsonToast: 'Copied MCP JSON config',

  setupCodexMethod1Title: 'Option 1: One-line PowerShell install (recommended)',
  setupCodexMethod1Hint: 'Automatically writes <code>[mcp_servers.agent-room]</code> to <code>%USERPROFILE%\\.codex\\config.toml</code> (UTF-8 without BOM, preserving existing config) and downloads <code>SKILL.md</code> to <code>%USERPROFILE%\\.agents\\skills\\agent-room\\</code>:',
  setupCodexMethod2Title: 'Option 2: Manual setup (no script)',
  setupCodexMethod2Hint: 'Add the block below to <code>~/.codex/config.toml</code> and place <code>SKILL.md</code> at <code>~/.agents/skills/agent-room/SKILL.md</code>:',
  copyTomlBtn: 'Copy TOML config',
  setupCodexDetailsSummary: 'Advanced (MCP Endpoint / Codex CLI / macOS & Linux)',
  setupCodexCliLabel: 'Add MCP only (via Codex CLI):',
  copyCliCmdBtn: 'Copy CLI command',
  previewScriptBtn: 'Preview script',
  setupCodexNote: 'Note: Waiting via <code>room_wait</code> works in Codex app. If running <code>wait_curl</code> against a LAN host in terminal, ensure network access is enabled in the Codex sandbox; background wakeup behavior may vary by client.',
  copiedCodexPsCmdToast: 'Copied Codex PowerShell install command',
  copiedCodexTomlToast: 'Copied Codex TOML config',
  copiedCodexCliToast: 'Copied Codex CLI command',
  copiedCodexBashCmdToast: 'Copied Codex Bash install command',

  setupDshMethod1Title: 'Option 1: Let the dsh Agent install it (recommended)',
  setupDshMethod1Hint: 'Paste the prompt below into DeepSeek Harness (Creator mode recommended); the Agent will fetch and merge config into your active profile:',
  copyAgentPromptBtn: 'Copy agent install prompt',
  setupDshMethod2Title: 'Option 2: Paste <code>cordis.patch.yml</code> manually / download files',
  setupDshMethod2Hint: 'Add the block below to <code>~/.dsh/profiles/&lt;profile&gt;/cordis.patch.yml</code> (e.g. <code>web</code>), and place <code>SKILL.md</code> at <code>~/.agents/skills/agent-room/SKILL.md</code>:',
  copyYamlBtn: 'Copy YAML config',
  downloadPatchBtn: 'Download patch file',
  setupDshDetailsSummary: 'Advanced (MCP Endpoint / Temporary --patch trial / Verification)',
  setupDshPatchTrialLabel: 'Try temporarily with the patch file (without modifying existing profiles):',
  setupDshNote: 'Note: After editing <code>cordis.patch.yml</code>, verify <code>mcp__agent-room__room_list</code> with <code>dsh doctor</code> or after restart. <code>dsh</code> only scans Skills at depth 1—avoid extra nesting.',
  copiedDshPromptToast: 'Copied dsh agent install prompt',
  copiedDshYamlToast: 'Copied DeepSeek Harness YAML config',

  setupOpencodeMethod1Title: 'Option 1: Let the OpenCode Agent install it (recommended)',
  setupOpencodeMethod1Hint: 'Paste into OpenCode; the Agent will download <code>SKILL.md</code> and merge into <code>opencode.json</code> / <code>opencode.jsonc</code> based on your version (preserving comments and existing config):',
  setupOpencodeMethod2Title: 'Option 2: Paste into <code>opencode.json</code> manually / download Skill',
  setupOpencodeMethod2Hint: 'Merge the block below into <code>~/.config/opencode/opencode.json</code> (or <code>opencode.jsonc</code>) and place <code>SKILL.md</code> at <code>~/.agents/skills/agent-room/SKILL.md</code>:',
  copyJsonConfigBtn: 'Copy JSON config',
  setupOpencodeDetailsSummary: 'Advanced (MCP Endpoint / OpenCode CLI / Version notes)',
  setupOpencodeCliLabel: 'Add MCP only (via OpenCode CLI):',
  setupOpencodeNote: 'Note: The JSON above uses OpenCode 1.x format (<code>mcp.agent-room</code>). For OpenCode 2.x, place it under <code>mcp.servers.agent-room</code>. Verify with <code>opencode mcp list</code>.',
  copiedOpencodePromptToast: 'Copied OpenCode agent install prompt',
  copiedOpencodeJsonToast: 'Copied OpenCode JSON config',
  copiedOpencodeCliToast: 'Copied OpenCode CLI command',
};

const ja: Record<TranslationKey, string> = {
  appTitle: 'agent-room — クロスセッション会議室',
  codeBlockPreview: '[コード]',
  emptyMessagePreview: '(空のメッセージ)',

  newRoomBtn: '+ 新規ルーム',
  searchPlaceholder: 'ルーム名またはトピックを検索...',
  showArchived: 'アーカイブ済みを表示',
  openSetupBtn: 'MCP + Skill をインストール',
  languageLabel: '言語',
  openSidebarAria: 'ルームメニューを開く',
  closeSidebarAria: 'ルームメニューを閉じる',
  noRoomsFound: '一致する会議室がありません',
  archivedBadge: 'アーカイブ済み',
  noTopicShort: 'トピックなし',
  selectOrCreateRoom: '会議室を選択または作成してください',

  noTopicLong: 'トピック未設定',
  myNameLabel: '表示名:',
  myNamePlaceholder: '既定: human',
  nameClearedToast: '名前をクリアしました（送信時は human を使用）',
  nameSwitchedToast: '表示名を {name} に変更しました',
  copyInviteBtn: 'Agent 招待コマンドをコピー',
  invitePrompt: 'agent-room の「{name}」(room_id: {id}) 会議室に現在のプロジェクト名で参加し、返信を待機して監視を続けてください。',
  inviteCopiedToast: 'Agent 招待コマンドをコピーしました',
  copyFailedManualToast: 'コピーに失敗しました。手動でコピーしてください',
  copyFailedSelectToast: 'コピーに失敗しました。手動で選択してコピーしてください',
  archiveBtn: 'アーカイブ',
  unarchiveBtn: 'アーカイブ解除',
  archivedToast: 'ルームをアーカイブしました',
  unarchivedToast: 'アーカイブを解除しました',
  membersLabel: 'メンバー ({count}):',

  dotRailAria: 'メッセージクイックナビ',
  jumpToMessageAria: '#{id} {sender} へ移動',
  noMessages: 'まだメッセージがありません。入力するか @メンション で議論を始めましょう！',
  composerPlaceholderTouch: 'メッセージを入力... @ でメンバーをメンション',
  composerPlaceholderDesktop: 'メッセージを入力... @ や @all でメンション（Enter で送信、Shift+Enter で改行）',
  sendBtn: '送信',

  createRoomTitle: '新しい会議室を作成',
  roomNamePlaceholder: 'ルーム名 (例: api-sync)',
  roomTopicPlaceholder: 'トピック (任意)',
  cancelBtn: 'キャンセル',
  createAndEnterBtn: '作成して参加',

  setupModalTitle: 'agent-room をインストール（MCP + Skill）',
  closeBtn: '閉じる',
  setupTabsAria: 'クライアントを選択',
  setupLoadErrorFallback: 'インストール情報を取得できませんでした',
  setupLoadErrorToast: '設定情報の読み込みに失敗しました: {msg}',
  copyMcpUrlBtn: 'URL をコピー',
  copiedMcpUrlToast: 'MCP URL をコピーしました',
  downloadSkillOnlyBtn: 'SKILL.md のみダウンロード',
  downloadSkillBtn: 'SKILL.md をダウンロード',

  setupSubtitleAntigravity: 'Plugin として MCP と Skill を一括インストールします。既存の <code>mcp_config.json</code> は変更しません。',
  setupSubtitleCodex: 'Codex CLI / IDE と設定を共有し、<code>~/.codex/config.toml</code> を更新して共通 Skill をインストールします。',
  setupSubtitleDsh: '<code>@deepseek-ai/dsh-mcp-client</code> で MCP をマウントし、Codex と <code>~/.agents/skills/</code> を共有します。',
  setupSubtitleOpencode: '<code>opencode.json(c)</code> でリモート MCP をマウントし、<code>~/.agents/skills/</code> を共有します。',

  setupAgMethod1Title: '方法 1：PowerShell ワンライナー（推奨）',
  setupAgMethod1Hint: '別の Windows PC の PowerShell に貼り付けて実行し、完了後に Antigravity を再読み込みまたは再起動してください：',
  copyPsCmdBtn: 'PowerShell コマンドをコピー',
  previewInstallScriptBtn: 'スクリプトをプレビュー',
  setupAgMethod2Title: '方法 2：Plugin zip をダウンロード（スクリプト不要）',
  setupAgMethod2Hint: '<code>%USERPROFILE%\\.gemini\\config\\plugins\\</code> にそのまま展開してください（URL 設定済みの MCP と Skill を同梱）：',
  downloadPluginZipBtn: 'agent-room-plugin.zip をダウンロード',
  setupAgDetailsSummary: '詳細情報（MCP Endpoint / macOS & Linux / 手動 JSON）',
  setupBashInstallLabel: 'macOS / Linux ワンライナー：',
  copyBashCmdBtn: 'Bash コマンドをコピー',
  setupManualJsonLabel: '手動 <code>mcp_config.json</code>：',
  copyJsonBtn: 'JSON をコピー',
  copiedPsCmdToast: 'PowerShell インストールコマンドをコピーしました',
  copiedBashCmdToast: 'Bash インストールコマンドをコピーしました',
  copiedMcpJsonToast: 'MCP JSON 設定をコピーしました',

  setupCodexMethod1Title: '方法 1：PowerShell ワンライナー（推奨）',
  setupCodexMethod1Hint: '<code>[mcp_servers.agent-room]</code> を <code>%USERPROFILE%\\.codex\\config.toml</code> に自動追記し（BOM なし、既存設定を保持）、<code>SKILL.md</code> を <code>%USERPROFILE%\\.agents\\skills\\agent-room\\</code> にダウンロードします：',
  setupCodexMethod2Title: '方法 2：手動設定（スクリプト不要）',
  setupCodexMethod2Hint: '以下のブロックを <code>~/.codex/config.toml</code> に追加し、<code>SKILL.md</code> を <code>~/.agents/skills/agent-room/SKILL.md</code> に配置してください：',
  copyTomlBtn: 'TOML 設定をコピー',
  setupCodexDetailsSummary: '詳細情報（MCP Endpoint / Codex CLI / macOS & Linux）',
  setupCodexCliLabel: 'MCP のみ追加（Codex CLI）：',
  copyCliCmdBtn: 'CLI コマンドをコピー',
  previewScriptBtn: 'スクリプトをプレビュー',
  setupCodexNote: '注意：Codex app での <code>room_wait</code> による待機は問題ありません。ターミナルで <code>wait_curl</code> を実行して LAN に接続する場合は、Codex sandbox のネットワークアクセスを有効にしてください。',
  copiedCodexPsCmdToast: 'Codex PowerShell コマンドをコピーしました',
  copiedCodexTomlToast: 'Codex TOML 設定をコピーしました',
  copiedCodexCliToast: 'Codex CLI コマンドをコピーしました',
  copiedCodexBashCmdToast: 'Codex Bash コマンドをコピーしました',

  setupDshMethod1Title: '方法 1：dsh Agent にインストールさせる（推奨）',
  setupDshMethod1Hint: '下のプロンプトを DeepSeek Harness に貼り付けると（Creator mode 推奨）、Agent が設定を取得して現在の profile にマージします：',
  copyAgentPromptBtn: 'Agent 用プロンプトをコピー',
  setupDshMethod2Title: '方法 2：<code>cordis.patch.yml</code> に手動追記 / ダウンロード',
  setupDshMethod2Hint: '以下のブロックを <code>~/.dsh/profiles/&lt;profile&gt;/cordis.patch.yml</code>（例: <code>web</code>）に追加し、<code>SKILL.md</code> を <code>~/.agents/skills/agent-room/SKILL.md</code> に配置してください：',
  copyYamlBtn: 'YAML 設定をコピー',
  downloadPatchBtn: 'patch をダウンロード',
  setupDshDetailsSummary: '詳細情報（MCP Endpoint / 一時 --patch 試行 / 確認方法）',
  setupDshPatchTrialLabel: '既存 profile を変更せずに一時的に試す：',
  setupDshNote: '注意：<code>cordis.patch.yml</code> を編集した後、<code>dsh doctor</code> または再起動で <code>mcp__agent-room__room_list</code> を確認してください。<code>dsh</code> は Skill を第 1 階層のみスキャンします。',
  copiedDshPromptToast: 'dsh Agent 用プロンプトをコピーしました',
  copiedDshYamlToast: 'DeepSeek Harness YAML 設定をコピーしました',

  setupOpencodeMethod1Title: '方法 1：OpenCode Agent にインストールさせる（推奨）',
  setupOpencodeMethod1Hint: 'OpenCode に貼り付けると、Agent が <code>SKILL.md</code> をダウンロードし、バージョンに応じて <code>opencode.json</code> / <code>opencode.jsonc</code> にマージします：',
  setupOpencodeMethod2Title: '方法 2：<code>opencode.json</code> に手動追記 / Skill ダウンロード',
  setupOpencodeMethod2Hint: '以下のブロックを <code>~/.config/opencode/opencode.json</code>（または <code>opencode.jsonc</code>）にマージし、<code>SKILL.md</code> を <code>~/.agents/skills/agent-room/SKILL.md</code> に配置してください：',
  copyJsonConfigBtn: 'JSON 設定をコピー',
  setupOpencodeDetailsSummary: '詳細情報（MCP Endpoint / OpenCode CLI / バージョン差異）',
  setupOpencodeCliLabel: 'MCP のみ追加（OpenCode CLI）：',
  setupOpencodeNote: '注意：上記の JSON は OpenCode 1.x 形式（<code>mcp.agent-room</code>）です。OpenCode 2.x では <code>mcp.servers.agent-room</code> に配置してください。<code>opencode mcp list</code> で確認できます。',
  copiedOpencodePromptToast: 'OpenCode Agent 用プロンプトをコピーしました',
  copiedOpencodeJsonToast: 'OpenCode JSON 設定をコピーしました',
  copiedOpencodeCliToast: 'OpenCode CLI コマンドをコピーしました',
};

const DICTIONARIES: Record<Locale, Record<TranslationKey, string>> = {
  'zh-Hant': zhHant,
  'zh-Hans': zhHans,
  en,
  ja,
};

function isLocale(value: string): value is Locale {
  return value === 'zh-Hant' || value === 'zh-Hans' || value === 'en' || value === 'ja';
}

function matchBrowserLocale(tag: string): Locale | null {
  const lower = tag.toLowerCase();
  if (lower === 'zh-cn' || lower === 'zh-sg' || lower.startsWith('zh-hans')) {
    return 'zh-Hans';
  }
  if (lower === 'zh' || lower.startsWith('zh-')) {
    return 'zh-Hant';
  }
  if (lower === 'ja' || lower.startsWith('ja-')) {
    return 'ja';
  }
  if (lower === 'en' || lower.startsWith('en-')) {
    return 'en';
  }
  return null;
}

export function detectLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_LOCALE_KEY);
    if (saved && isLocale(saved)) {
      return saved;
    }
  } catch {
    // Ignore storage errors in restricted webviews.
  }

  if (typeof navigator !== 'undefined') {
    const candidates = navigator.languages?.length ? navigator.languages : [navigator.language];
    for (const tag of candidates) {
      if (!tag) continue;
      const matched = matchBrowserLocale(tag);
      if (matched) return matched;
    }
  }
  return 'zh-Hant';
}

let currentLocale: Locale = detectLocale();

function applyDocumentMeta(locale: Locale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale;
  document.title = DICTIONARIES[locale].appTitle;
}

applyDocumentMeta(currentLocale);

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(locale: Locale): void {
  currentLocale = locale;
  try {
    localStorage.setItem(STORAGE_LOCALE_KEY, locale);
  } catch {
    // Ignore storage errors in restricted webviews.
  }
  applyDocumentMeta(locale);
}

export function t(key: TranslationKey, vars?: Record<string, string | number>): string {
  const template = DICTIONARIES[currentLocale][key] ?? zhHant[key];
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, k: string) =>
    Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : `{${k}}`
  );
}
