# Codex Bridge — 主 Agent × Local OpenAI Codex CLI 协作规则

本插件提供本地 `codex-bridge_codex` MCP 工具集（`codex_discuss` / `codex_reply` / `codex_delegate` / `codex_review` / `codex_job_status` / `codex_job_cancel`），设计为**零侵入共存**：不覆盖或抢占其他工作流插件（如上游 `swarm-forge`）的默认路由。

## 1. 协作触发边界
- **技术讨论（只读）**：当用户要求“和 Codex 讨论 / 听听 Codex 意见”，或在复杂架构权衡、疑难根因排查中需要第二视角时，调用 `codex_discuss`（多轮追问用 `codex_reply` 续接 `sessionId`）。
- **单主线委派编码**：当用户要求“交给 Codex 做 / 让 Codex 重构”，或在无其他编排插件接管的单主线跨文件任务中需要异步长链路编码时，先查项目 `.agents/wiki/`（若存在）提炼复用约束并声明禁止 Codex 编辑 `.agents/wiki/**`，再调用 `codex_delegate` + `waitCommand` 零轮询等待；完成后按需由 AGY 刷新 `.agents/wiki/`。
- **混合蜂巢并发（显式命令 `/codex-swarm`）**：仅当用户显式调用 `/codex-swarm` 时，加载 `codex-swarm` 技能作为唯一总控编排（原生 Swarm 面板展示 Codex 输出，复用 `.agents/wiki/` 资产而不改动任何第三方插件文件），绝不抢占其他插件（如 `swarm-forge`）对普通自然语言 Swarm 请求的默认路由。

## 2. 并发写冲突与工作区隔离
- 非 Swarm 模式下，Codex 处于 `workspace-write` 运行中时，主 Agent **不得并发编辑同一工作区内的代码文件**；确需并行编辑时传 `worktree: true`。
- Swarm 模式下，`codex-author-*` 代理节点复用原生 Swarm 分配的 `workspace: "share"` 独立副本（传当前工作区路径作 `cwd`、设 `worktree: false`），并传 `workerName` 标识来源。

## 3. 收尾 Codex 审阅与去重
- **免触发**：纯问答、未改代码，或单文件局部微调/小 Bug 极速直出（本地类型/单测自检即可）。
- **单主线跨文件/核心逻辑变更**：在交付前主动调用 `codex_review`（默认 `scope: "uncommitted"`，只读沙箱）独立审阅；修复高危或功能性缺陷后在最终回复中简明附上审阅结论。
- **跨插件去重**：若当前待交付的同一修订版本（覆盖全部变更文件）**已通过其他工作流（如 `swarm-forge` 或 `/codex-swarm`）的独立跨家族异构终审**，跳过重复的收尾 `codex_review`。

## 4. 操作手册
- 工具参数、零轮询等待、多轮续接与 Proxy Worker 执行细节见 `codex-collab` 技能；显式混合蜂巢编排见 `codex-swarm` 技能。
