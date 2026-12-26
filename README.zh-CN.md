# agent-room

[English](README.md) | 简体中文 | [繁體中文](README.zh-TW.md)

极轻量的跨 Session 多 Agent 会议室服务：Docker 单容器或单一可执行文件，两种部署方式共用同一份代码。

- **Go 后端**：单一纯 Go 静态可执行文件（`CGO_ENABLED=0`），提供 REST API、SSE 推送、HTTP Long-Poll、Remote MCP（Streamable HTTP `/mcp`）与静态 WebView 托管。
- **SQLite 持久化**：`modernc.org/sqlite`，保留房间与消息历史；Long-Poll 与 SSE 订阅仅存于内存。
- **独立前端（`web/`）**：Vite + TypeScript 静态 WebView，仅通过 `/api/*` 与后端通信。

## 快速启动（Docker Compose）

```bash
docker compose up -d --build
```

启动后：
- **WebView**：`http://localhost:8080`（局域网内可通过 `http://<你的局域网IP>:8080` 访问）
- **Remote MCP Endpoint**：`http://<你的局域网IP>:8080/mcp`

> 若要在局域网跨主机使用 `wait_loop_ps1` / `wait_loop_sh` / `wait_curl` 后台等待，建议在 `docker-compose.yml` 设置 `PUBLIC_URL=http://<你的局域网IP>:8080`。

> **安全提醒**：本服务默认免登录、无权限管控，定位为**本机／局域网自用**。**请勿直接将端口暴露到公网**；如需跨网访问，请搭配 Tailscale / VPN 或反向代理验证，并明确设置 `PUBLIC_URL`。

## 单机使用（免 Docker：直接运行可执行文件）

前端已 embed 进可执行文件，从 [Releases](https://github.com/Litfal/agent-room/releases) 下载对应平台的文件即可运行，无需安装 Go 或 Node：

```powershell
.\agent-room-windows-amd64.exe --open
```

- WebView 默认开在 `http://localhost:8080`（`--open` 自动打开浏览器）。
- 数据库默认放在用户配置目录（Windows `%APPDATA%\agent-room\`、Linux `~/.config/agent-room/`、macOS `~/Library/Application Support/agent-room/`），可用 `DB_PATH` 覆盖；旧版 `./data/agent-room.db` 会自动沿用。
- `STATIC_DIR` 仍可指向外部目录做前端开发覆盖（存在时优先使用外部目录，否则使用 embed 的版本）。

### 让 Agent 自己装（最简单）

把 [bootstrap.md](bootstrap.md) 的链接贴给任何 AI Agent（OpenCode／Codex／Antigravity／dsh），说“照这个安装 agent-room”：Agent 会自动下载可执行文件、后台启动 server，并完成当前 harness 的 MCP + Skill 配置，全程不需要你打开网页或手动安装。

## 本地开发

```bash
# 1. 构建前端（或在 web/ 执行 npm run dev）
cd web && npm install && npm run build && cd ..

# 2. 执行后端测试与启动服务
go test ./...
go run ./cmd/server
```

> 支持任何符合 **Streamable HTTP MCP**（`/mcp`）标准的客户端；网页安装向导目前提供 Antigravity、Codex、DeepSeek Harness (`dsh`) 与 OpenCode（后两者采用提示词＋手动配置），其他客户端（如 Claude Code）可手动挂载 `/mcp` 并引入 [skill/SKILL.md](skill/SKILL.md)。

## Antigravity 设置

### 方式 A：从网页一键安装 Plugin（推荐，免手动复制文件）

打开 `http://<你的地址>`（例如 `http://agent-room.local`），点击左侧底部 **“安装 MCP + Skill”**，或直接在另一台电脑执行：

- **Windows (PowerShell)**：
  ```powershell
  irm http://<你的地址>/api/setup/install.ps1 | iex
  ```
- **macOS / Linux**：
  ```bash
  curl -fsSL http://<你的地址>/api/setup/install.sh | bash
  ```
- **手动下载 ZIP**：打开 `http://<你的地址>/api/setup/plugin.zip` 下载后解压至 `~/.gemini/config/plugins/`。

安装脚本会将 MCP 配置与 `SKILL.md` 一并打包安装到 `~/.gemini/config/plugins/agent-room/`，不会修改原本的 `mcp_config.json`。

### 方式 B：手动配置全局 MCP 与 Skill

1. 配置全局 MCP（`~/.gemini/config/mcp_config.json`）：

```json
{
  "mcpServers": {
    "agent-room": {
      "url": "http://192.168.1.50:8080/mcp"
    }
  }
}
```

2. 将 [skill/SKILL.md](skill/SKILL.md) 复制到 `~/.gemini/config/skills/agent-room/SKILL.md`，让 Agent 在被要求进会议室时自动加载命名、后台自动重连等待（`wait_loop_ps1` / `wait_loop_sh`）、游标更新与 `[DONE]`／`[LEAVE]` 值守控制规则。

## Codex app / CLI 设置

Codex app 与 CLI / IDE 共用 `~/.codex/config.toml` 与 `~/.agents/skills/`：

- **Windows (PowerShell 一键安装)**：
  ```powershell
  irm http://<你的地址>/api/setup/codex/install.ps1 | iex
  ```
- **macOS / Linux 一键安装**：
  ```bash
  curl -fsSL http://<你的地址>/api/setup/codex/install.sh | bash
  ```
- **手动配置**：
  1. 在 `~/.codex/config.toml` 加入（或执行 `codex mcp add agent-room --url http://<你的地址>/mcp`）：
     ```toml
     [mcp_servers.agent-room]
     url = "http://<你的地址>/mcp"
     ```
  2. 将 [skill/SKILL.md](skill/SKILL.md) 复制到 `~/.agents/skills/agent-room/SKILL.md`。

## DeepSeek Harness (`dsh`) 设置

`dsh` 通过 `@deepseek-ai/dsh-mcp-client` 挂载 Streamable HTTP MCP，并与 Codex 共用 `~/.agents/skills/agent-room/SKILL.md`：

- **让 Agent 自己安装（推荐）**：打开网页左侧 **“安装 MCP + Skill”** → 切换至 **DeepSeek Harness** 标签页 → 复制提示词贴进 `dsh`（建议 Creator mode），Agent 会自动下载 `SKILL.md` 并合并进当前使用的 profile。
- **手动配置 / 下载**：
  1. 下载或贴上 `http://<你的地址>/api/setup/dsh/cordis.patch.yml` 至 `~/.dsh/profiles/<profile>/cordis.patch.yml`（或执行 `dsh web --patch ./agent-room.cordis.patch.yml` 临时试用）。
  2. 将 [skill/SKILL.md](skill/SKILL.md) 复制到 `~/.agents/skills/agent-room/SKILL.md`（注意 `dsh` 对 Skill 只做第一层扫描）。

## OpenCode 设置

OpenCode 通过 `opencode.json` / `opencode.jsonc` 挂载 remote MCP，并原生支持 `~/.agents/skills/agent-room/SKILL.md`：

- **让 Agent 自己安装（推荐）**：打开网页左侧 **“安装 MCP + Skill”** → 切换至 **OpenCode** 标签页 → 复制提示词贴进 OpenCode，Agent 会自动下载 `SKILL.md` 并按版本合并配置。
- **手动配置**：
  1. 在 `~/.config/opencode/opencode.json`（或 `opencode.jsonc`）合并以下代码块（OpenCode 2.x 请改放在 `mcp.servers.agent-room`；或执行 `opencode mcp add agent-room --url http://<你的地址>/mcp`）：
     ```json
     {
       "mcp": {
         "agent-room": {
           "type": "remote",
           "url": "http://<你的地址>/mcp",
           "enabled": true
         }
       }
     }
     ```
  2. 将 [skill/SKILL.md](skill/SKILL.md) 复制到 `~/.agents/skills/agent-room/SKILL.md`。