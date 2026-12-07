# Codex Bridge — 主 Agent × Codex CLI 协作规则（兼容 Swarm Forge）

主 Agent 与 Swarm Worker 均拥有本地 `codex-bridge_codex` MCP 工具集（`codex_discuss` / `codex_reply` / `codex_delegate` / `codex_review` / `codex_job_status` / `codex_job_cancel`），按以下双轨互补规则与 `swarm-forge` 协同运行，不互斥、不重复审阅：

## 1. 三档双轨互补路由
- **极速直出（单文件 / 5 分钟内明确局部微调）**：主 Agent 直接在 AGY 内完成并自检，不拉起 Codex 或 Swarm。
- **单主线跨文件任务（无需多路并行）→ `codex-bridge` 单兵委派**：涉及跨多文件重构、后端重逻辑、长链路疑难排障时，主 Agent 先查 `.agents/wiki/`（若存在）提炼复用约束与 `PITFALLS.md`，再通过 `codex_delegate` 委派给 Codex 执行，按返回的 `waitCommand` 零轮询等待；交付收尾若变更了组件变体或模块拓扑，由 AGY 触发 `ts-repo-wiki` 刷新 `.agents/wiki/`。
- **多模块并行 / 前后端协同 / 显式要求蜂巢（`/swarm`、“用 swarm 推进”）→ `swarm-forge` 融合蜂巢**：交由 `swarm-delivery` 编排，后端/重构/排障切片默认由 `codex-author-*`（Flash Proxy Worker + `codex_delegate`）执行，前端/UI 切片默认由 Gemini 4 执行，交叉异构终审，`.agents/wiki/` 始终由 AGY `scout`/`wiki` 维护。
- **技术讨论与方案对齐**：面临多方案权衡、根因待验证或用户要求“和 Codex 讨论”时，主动调用 `codex_discuss`（只读），多轮追问用 `codex_reply` 续接 `sessionId`。

## 2. 并发写冲突与工作区隔离
- 非 Swarm 模式下，Codex 处于 `workspace-write` 运行中时，主 Agent **不得并发编辑同一工作区内的代码文件**；确需并行编辑时传 `worktree: true`。
- Swarm 模式下，`codex-author-*` 代理节点复用原生 Swarm 分配的 `workspace: "share"` 独立副本（传当前工作区路径作 `cwd`、设 `worktree: false`），并在工具参数中传 `workerName` 标识来源。

## 3. 收尾 Codex 审阅门禁（与极速直出、Swarm 终审自动去重）
- **极速直出通道（单文件局部微调/明确小 Bug）**：按第 1 条在 AGY 内直接修改并跑本地类型/单测自检即可，**免触发收尾 `codex_review`**。
- **非 Swarm 的跨文件/核心逻辑/配置架构变更**：收尾前必须主动调用 `codex_review`（默认 `scope: "uncommitted"`）独立审阅；修复高危/功能性缺陷并复验后，在最终汇报中简明附上审阅结论。
- **Swarm 融合模式**：若本任务已通过 Swarm Phase 3 **真正跨家族异构** `reviewer` 达标放行，**跳过重复的收尾 `codex_review`**（若因配额受限退化为同家族兜底审阅，可按需补跑一次 `codex_review`）。

## 4. 详细操作手册
- 首次调用、多轮续接、Swarm Thin Proxy Worker 桥接协议或排查超时/取消时，读取 `codex-collab` 技能获取完整 SOP。
