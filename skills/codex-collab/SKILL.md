---
name: codex-collab
description: >-
  Operational guide for collaborating with local OpenAI Codex CLI via the
  codex-bridge MCP server (`codex_discuss`, `codex_reply`, `codex_delegate`,
  `codex_review`, `codex_job_status`, `codex_job_cancel`) and the zero-polling
  background waiter `bin/wait-job.mjs`. Covers standalone delegation, multi-turn
  discussion, end-of-task review, and Swarm Thin Proxy Worker integration
  (`codex-author-*` / `codex-reviewer`) so Codex outputs render natively in Swarm UI.
---

# Codex Collaboration SOP (`codex-collab`)

## Tool Quick Reference (`codex-bridge_codex` MCP server)

| Tool | Sandbox | Execution Mode | Primary Use |
| :--- | :--- | :--- | :--- |
| `codex_discuss` | `read-only` | Sync up to `syncWaitSec` (default 120s), auto-downgrades to async handle | Architecture debate, root-cause second opinion, design critique |
| `codex_reply` | Inherits session | Sync by default (`async: true` for long follow-ups) | Multi-turn follow-up on an existing `sessionId` (including Swarm Round 2 fixes) |
| `codex_delegate` | `workspace-write` (or `read-only`) | Immediate async (`jobId` + `waitCommand`) | Multi-file implementation, refactoring, backend/debugging slices |
| `codex_review` | Read-only review | Sync up to `syncWaitSec` (default 180s), auto-downgrades to async | Independent code review; supports `focusPrompt` + `verificationSummary` |
| `codex_job_status` | N/A | Immediate | Check live progress/result by `jobId`, or list recent jobs (filterable by `workerName`) |
| `codex_job_cancel` | N/A | Immediate | Kill a stuck or unneeded Codex job process tree |

*All 4 execution tools accept optional `workerName` (e.g., `"codex-author-api"`, `"codex-reviewer"`) so multi-worker Swarm runs are tagged cleanly in `codex_job_status` and in `wait-job.mjs` live log prefixes (`[workerName | Ns]`).*

---

## 1. Multi-Turn Technical Discussion
1. Call `codex_discuss` with `cwd` (workspace root) and a concrete `prompt` (context, file paths, question/tradeoffs).
2. Save the returned `sessionId`.
3. To challenge an assumption, share new evidence, or drill deeper, call `codex_reply` with the same `sessionId` and `cwd`.
4. Never ask Codex to edit files during `codex_discuss` (it runs in `read-only` sandbox).

---

## 2. Standalone Single-Track Delegation + `.agents/wiki/` Continuity
Use this for cross-file tasks that do not need multi-worker parallelism:

1. **Pre-read `.agents/wiki/` (if present)**: Check `.agents/wiki/INDEX.md`, `PITFALLS.md`, and `_generated/COMPONENT_INDEX.md` first, then embed the relevant reuse constraints, file paths, and invariants into `prompt`. Explicitly tell Codex **never to edit any file under `.agents/wiki/**`** (all `.agents/wiki/` maintenance belongs to AGY `ts-repo-wiki`).
2. Prepare a self-contained brief in `prompt`:
   - **Goal**: What outcome is needed.
   - **Context & Wiki Constraints**: Key files, existing components/variants to reuse, `.agents/wiki/PITFALLS.md` rules, and architecture invariants.
   - **Scope**: What Codex should modify (and what NOT to touch).
   - **Verification**: Exact bounded test/typecheck command Codex must run before finishing.
3. Call `codex_delegate` (`cwd`, `prompt`; set `worktree: true` only if you plan to edit files in parallel).
4. **Zero-polling wait**: Run the returned `waitCommand` via `run_command` (`WaitMsBeforeAsync: 5000`, `NotificationTimeoutSeconds: 600`).
   - Stop calling tools while waiting (or do read-only work only — never edit files concurrently in `workspace-write` mode).
   - `wait-job.mjs` streams every incremental Codex activity line (`cmd`, `files`, `msg`) and wakes you automatically on completion with `STATUS`, `SESSION_ID`, `MODIFIED_FILES`, and Codex's final reply.
5. Inspect `git status` / `git diff` and verify locally. For follow-up edits, call `codex_reply` with the saved `sessionId` (`async: true` for substantial work).
6. **Post-delivery `.agents/wiki/` refresh**: If the workspace uses `.agents/wiki/` and the change altered exported components/variants, module dependencies, or architecture patterns, run `ts-repo-wiki` (`scan_ts_graph.mjs` + incremental semantic update) after review passes.

---

## 3. Standalone End-of-Task Code Review Gate
Before declaring a **non-Swarm** code-changing task complete (skip if the task already passed Swarm Phase 3 independent cross-family review):
1. Call `codex_review` with `cwd` and `scope: "uncommitted"` (or `scope: "base"` + `baseBranch` if commits were already made).
2. Optionally pass `verificationSummary` (your typecheck/test output) and `focusPrompt` (acceptance criteria or risk checklist).
3. If `codex_review` returns `status: "running"` on a large diff, run its `waitCommand` via `run_command` to wait without polling.
4. Address blocking/high-severity findings (or debate via `codex_reply` with the review's `sessionId`), re-verify tests, and include a concise review verdict summary in your final reply.

---

## 4. Swarm Thin Proxy Worker Bridge SOP (Native Swarm UI Integration)
When `swarm-forge` assigns a Swarm Worker (`gemini-3.8-flash-medium`) to run Codex as an **Author** or **Reviewer**, the worker acts as a **Thin Proxy** so Codex's lifecycle, live logs, and verdicts appear natively in Swarm UI (`open_board` Overview, Board thread, and Worker detail log):

### Core Proxy Invariants
- **Never implement business code or perform subjective reviews yourself** — delegate all coding/review judgment to Codex via `codex-bridge_codex`.
- **Keep Board posts crisp (Start + Finish)**: Post one short start notice so Swarm UI reflects active work, then wait zero-polling via `wait-job.mjs` (its live `[workerName | Ns]` output streams inside your Worker detail view), and post the structured completion result to the Board.
- **Reuse Swarm's `workspace: "share"` directly**: Pass your current working directory as `cwd` and leave `worktree: false` so Swarm's native branch merge and `kill` cleanup work seamlessly.
- **Preserve `sessionId` across rounds**: Stay `waiting` on the Board after Round 1. On Round 2 fixes, call `codex_reply` with your saved `sessionId` (`async: true`) so Codex retains full context from Round 1.

### A. `codex-author-<slice>` Proxy Flow
1. **Start notice**: Call `post_message` with a one-liner:
   `[codex:started] 启动 Codex 执行 <slice> 切片（工作目录已隔离），完成后汇报 diff 与局部单测。`
2. **Delegate**: Call `codex_delegate`:
   - `cwd`: your current workspace root (absolute path)
   - `workerName`: your exact Swarm roster name (e.g., `codex-author-backend`)
   - `worktree`: `false`
   - `prompt`: self-contained brief containing the Swarm 6-field contract (goal, `.agents/specs/<slug>.md`, `.agents/wiki/PITFALLS.md`, owned files, reuse/NEVER rules, bounded domain test command `<= 30s`, and instruction **not to edit any file under `.agents/wiki/**`**).
3. **Stream & Wait**: Execute the returned `waitCommand` via `run_command` (`WaitMsBeforeAsync: 5000`, `NotificationTimeoutSeconds: 600`). Save `SESSION_ID`, `JOB_ID`, `MODIFIED_FILES`, and Codex's reply.
4. **Land in Share Workspace & Handoff**:
   - Inspect `git status --short` and `git diff --stat`. If running in `workspace: "share"`, create a clean commit on your share branch as required by the Swarm brief.
   - Call `post_message` to `@<reviewer-name>` starting with `[done]` (include `Round 1/2`, `jobId`, `sessionId`, `git diff --stat`, local test result, and Codex's concise summary).
5. **Round 2 Fix (if `CHANGES_REQUESTED`)**:
   - Post `[codex:round2] 收到审阅意见，续接 Codex session=<sessionId> 定向修复。`
   - Call `codex_reply` (`cwd`, `sessionId`, `workerName`, `async: true`, `prompt` containing the exact `[Blocker]`/`[Major]` findings and bounded local test command), wait via `waitCommand`, commit if in `share`, and post `[done] Round 2/2` back to `@<reviewer-name>`.
   - If Codex fails/crashes or Round 2 still cannot resolve a spec conflict, stop and `@coordinator [ESCALATE]`.

### B. `codex-reviewer` Proxy Flow (Cross-Family Review via Codex)
1. **Start notice**: Post `[codex:review-started] Round <1|2>/2：先执行唯一一次有界集成验证，再由 Codex 只读终审。`
2. **Run the Single Bounded Integration Gate**: Execute the bounded `tsc --noEmit` (or affected `typecheck`) + affected tests (`timeout <= 60s~90s`) directly in your shell via `run_command` (avoids read-only sandbox restrictions for test caches/temp files), and capture the concise pass/fail summary + error excerpts into `verificationSummary`.
3. **Invoke `codex_review`**:
   - `cwd`: integration workspace root
   - `workerName`: your Swarm roster name (e.g., `codex-reviewer`)
   - `scope`: `"uncommitted"` (or `"base"` + `baseBranch` if changes are committed on a branch)
   - `verificationSummary`: the exact typecheck + affected test output from step 2
   - `focusPrompt`: include the `strict-review` 5 gates (Reuse/No Dual-Track 25, Architecture/PGSQL/Redis/Hono Redlines 25, Spec Completeness & 4 UI States 20, TS Discipline 15, Bounded Verification 15), paths to `.agents/specs/<slug>.md`, `.agents/wiki/PITFALLS.md`, `_generated/COMPONENT_INDEX.md`, `_generated/graph.json`, relevant `arch-best-practices/references/*.md`, and the mandatory `### [Review 裁决 | Round <1|2>/2] 得分：<XX>/100 — <PASS | CHANGES_REQUESTED | ESCALATE>` Markdown format with proven `file:line` findings only.
   - `async`: `true` (then wait via `waitCommand` so live review progress streams in your Worker detail view).
4. **Read Full Output & Publish Normalized Verdict to Swarm Board**:
   - **Never rely on truncated waiter output**: if `wait-job.mjs` truncates a long reply (`12,000` chars), call `read_file` on `LAST_MESSAGE_FILE` to inspect Codex's complete review.
   - **Normalize envelope without altering findings**: Native `codex exec review` uses its own review rubric and may reply in prose instead of the `strict-review` Markdown header. Keep Codex's findings strictly faithful (never invent or drop issues), wrap them in the mandatory Swarm routing header `### [Review 裁决 | Round <1|2>/2] 得分：<XX>/100 — <PASS | CHANGES_REQUESTED | ESCALATE>` (with `jobId`, `sessionId`, and bounded verification status), and include Codex's original findings below.
   - **Routing gates (strict)**:
     - `PASS` **only** when bounded integration verification is **all-green** AND score `>= 90` AND zero `[Blocker]`/`[Major]`:
       - Single-reviewer mode → `@wiki` (or `@coordinator` if no wiki step)
       - Split cross-slice review mode (two reviewers covering separate slices) → `@coordinator` only (never wake `@wiki` until coordinator confirms **all** slice reviewers passed)
     - `CHANGES_REQUESTED` (Round 1 failing verification, score `< 90`, or any `[Blocker]`/`[Major]`) → `@<author-name>`
     - `ESCALATE` (Round 2 still failing verification, score `< 90`, or any remaining `[Blocker]`/`[Major]`) → `@coordinator [ESCALATE after 2 rounds]`

---

## 5. Troubleshooting
- **Binary override**: Auto-discovers `codex` from `CODEX_BIN` → `PATH` → `~/.codex/plugins/.plugin-appserver/codex.exe` → `~/.codex/config.toml` → `WindowsApps`. Set `CODEX_BIN` to pin a specific build.
- **Stuck job**: Run `codex_job_status` (optionally filtered by `workerName`) to inspect `recentActivities`; terminate cleanly with `codex_job_cancel`.
