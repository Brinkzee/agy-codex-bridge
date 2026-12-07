# Codex Bridge — AGY × Local Codex CLI

## 路由与播报

- 调用 `codex_discuss`、`codex_delegate`、`codex_review` 或启动 `/codex-swarm` 前，先用一句话告诉用户正在查证、委派或审阅什么。
- **单文件微调**（文案、样式、局部小修）由 AGY 直接修改并运行定点检查，跳过 Codex 委派和收尾审阅。纯问答和无代码改动无需收尾审阅。
- **只读讨论**可用 `codex_discuss` 获取第二视角。通过 `codex_reply` 续接原 `sessionId`。
- **单主线跨文件交付**在没有其他工作流接管时默认走 Codex，用户明确要求 Codex 单线执行时也走此路径。先查代码和现有约定，再 `codex_delegate` + `waitCommand` 零轮询等待。做有界验证后，由 AGY 跨模型家族独立审阅 Codex 产出。AGY 编写的跨文件改动由 `codex_review` 收尾。有阻断问题时最多定向返修两轮。
- **混合蜂巢**仅由显式 `/codex-swarm` 启动，`codex-swarm` 是该任务的唯一总控。原有自然语言 Swarm 请求（如“用 swarm 推进”）和 `/swarm-delivery` 仍由上游工作流处理。遵循接管方的编排和审阅流程，避免并行启动第二套流程。

## 委派前先查代码

- 先查入口、调用方和测试。若有 `.agents/wiki/`，按需读 `INDEX.md`、`PITFALLS.md` 及 `_generated/` 的组件与依赖索引。
- 从代码和验证中解决技术问题。只向用户简明提出影响产品行为或交互边界的真实取舍，把验收、技术约束、文件范围和有界检查写进自足的 Codex brief。
- 优先扩展或组合现有组件、模块和契约。迁移调用方并清理被替代的重复入口，避免同一职责留下新旧两套 API。保留受支持的兼容契约，并将 `.agents/wiki/**` 的维护交由 AGY。

## 隔离与审阅去重

- Codex 在 `workspace-write` 中运行时，AGY 对同一工作区只读。确需并行写入则传 `worktree: true`。混合 Swarm 的轻代理直接复用原生分配的工作区，传实际 `cwd`、`worktree: false` 和 `workerName`。
- `codex_review` 默认使用 `scope: "uncommitted"`，附验收标准与验证结果。AGY 审阅 Codex 产出时，独立核对完整改动和验证证据。
- 只有同一待交付修订的**全部改动**已通过独立跨家族终审时，才跳过重复审阅。核对提交及工作树 diff，未提交改动不能只凭 `HEAD` 去重。返修改动使受影响的签核失效。

工具参数、brief 和返修见 `codex-collab`，混合编排见 `codex-swarm`。
