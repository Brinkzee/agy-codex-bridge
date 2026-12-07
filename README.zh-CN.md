# Codex Bridge（Google Antigravity 插件）

<p align="center">
  <img src="./assets/logo.svg" alt="Codex Bridge Logo" width="112" height="112" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <strong>简体中文</strong>
</p>

**Codex Bridge** 是一个零外部依赖的 Google Antigravity（AGY）插件，通过轻量级 Stdio MCP Server（`codex-bridge_codex`）将 Antigravity 主 Agent 与本机 **OpenAI Codex CLI** 打通。

核心能力：
- **多轮技术讨论**（`codex_discuss` / `codex_reply`）：只读沙箱，持久保存 `sessionId`，适合架构权衡、根因排查与第二视角辩论。
- **零轮询异步委派编码**（`codex_delegate` + `bin/wait-job.mjs`）：立即返回任务句柄与后台等待器，实时流式输出增量步骤日志，完成后自动唤醒主 Agent。
- **独立只读代码审阅**（`codex_review`）：强制锁定 `sandbox_mode="read-only"`，支持传入调用方已执行的有界验证摘要（`verificationSummary`）。
- **显式 `/codex-swarm` 混合蜂巢交付**：将 Antigravity 模型（Gemini / Claude）与本机 Codex CLI **轻代理节点（Thin Proxy Worker）** 组合运行，使 Codex 的进度、diff 摘要与审阅裁决直接呈现在原生 Swarm 界面上，**全程不修改任何第三方插件文件**（含上游原版 `swarm-forge`）。

---

## 环境要求

1. **Node.js >= 20**（使用内置 `node:test`，零第三方运行时依赖）。
2. **本机已安装并登录 OpenAI Codex CLI**（支持 `npm i -g @openai/codex` 或 Codex 桌面客户端）。
   - 二进制自动探测顺序：`CODEX_BIN` 环境变量 → `PATH`（Windows 优先 `.exe` 再选 `.cmd`）→ `~/.codex/plugins/.plugin-appserver/codex(.exe)` → `~/.codex/config.toml` 中的 `CODEX_CLI_PATH` → WindowsApps 最新 `OpenAI.Codex_*` 安装包。
   - 默认模型与推理强度直接沿用 `~/.codex/config.toml`，支持每次调用按需覆盖。

---

## 安装与卸载

### 方式一：通过 Antigravity CLI 安装
```bash
agy plugin install https://github.com/Brinkzee/agy-codex-bridge
```

### 方式二：手动克隆到全局插件目录
- **Windows（PowerShell）**：
  ```powershell
  git clone https://github.com/Brinkzee/agy-codex-bridge "$env:USERPROFILE\.gemini\config\plugins\codex-bridge"
  ```
- **macOS / Linux**：
  ```bash
  git clone https://github.com/Brinkzee/agy-codex-bridge ~/.gemini/config/plugins/codex-bridge
  ```

安装后重载或重启 Antigravity（或在 **Customizations → Plugins** 中启用）并开启新对话即可生效。

### 卸载
在 Antigravity 插件管理页卸载或禁用，或直接删除 `~/.gemini/config/plugins/codex-bridge` 目录。运行期任务日志存放在 `~/.gemini/antigravity/plugin_data/codex-bridge/`，可按需一并清理。

---

## MCP 工具列表（`codex-bridge_codex`）

| 工具 | 沙箱策略 | 执行方式 | 用途 |
| :--- | :--- | :--- | :--- |
| `codex_discuss` | `read-only` | 同步（超过 `syncWaitSec` 自动转异步） | 架构权衡、根因排查、设计评审 |
| `codex_reply` | 继承原会话 | 同步或 `async: true` | 续接已有 `sessionId`（多轮讨论或 Swarm Round 2 定向返修） |
| `codex_delegate` | `workspace-write`（默认） | 立即异步（返回 `jobId` + `waitCommand`） | 跨多文件功能开发、结构重构、长链路排障 |
| `codex_review` | `read-only`（强制锁定） | 同步或 `async: true` | 对 `uncommitted` / `base` / `commit` 改动做独立审阅，支持 `verificationSummary` |
| `codex_job_status` | 无 | 即时返回 | 按 `jobId` 查进度与结果，或按 `workerName` 过滤最近任务列表 |
| `codex_job_cancel` | 无 | 即时返回 | 清理运行中的 Codex 进程树（Windows 用 `taskkill /T /F`，POSIX 杀整进程组） |

---

## 零侵入共存（3 种兼容模式）

`codex-bridge` 绝不改动其他插件目录，常驻规则保持克制，不抢占默认工作流路由：

1. **单独安装（未装 `swarm-forge`）**：直接使用 Codex 讨论、异步委派、收尾审阅，或输入 `/codex-swarm` 基于原生 `/swarm` 运行混合蜂巢。
2. **与未修改的原版 `swarm-forge` 同时启用**：
   - 日常普通请求与自然语言 Swarm 请求仍按上游 `swarm-forge` 原有路由运行，互不打架；
   - 需要 Gemini + Codex 混搭并发时显式输入 `/codex-swarm`，它会自动读取并由 AGY `scout` / `wiki` 维护同一套 `.agents/wiki/` 知识库资产，且同一修订已通过异构终审后不再重复触发收尾 `codex_review`。
3. **安装了 `swarm-forge` 但处于禁用状态**：表现与单独安装模式完全一致。

---

## 环境变量配置

| 变量名 | 说明 |
| :--- | :--- |
| `CODEX_BIN` | 可选，显式指定某个 `codex` 可执行文件的绝对路径。 |
| `CODEX_BRIDGE_DATA_DIR` | 可选，覆盖任务元数据与日志存储目录（默认使用 AGY 传入的 `${PLUGIN_DATA}`，未传入时回退至 `~/.gemini/antigravity/plugin_data/codex-bridge`）。 |

---

## 本地测试与校验

```bash
node --test test/*.test.mjs
```

如已安装 Antigravity CLI，可在发布前执行严格校验：

```bash
agy plugin validate --strict --json .
```

## 许可证

[MIT](./LICENSE)
