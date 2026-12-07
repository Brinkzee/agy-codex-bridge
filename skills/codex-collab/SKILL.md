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
1. Tell the user in one line what you will ask Codex to check. Call `codex_discuss` with `cwd` (workspace root) and a concrete `prompt` (context, file paths, question/tradeoffs).
2. Save the returned `sessionId`.
3. To challenge an assumption, share new evidence, or drill deeper, call `codex_reply` with the same `sessionId` and `cwd`.
4. Never ask Codex to edit files during `codex_discuss` (it runs in `read-only` sandbox).

---

## 2. Standalone Single-Track Delegation + `.agents/wiki/` Continuity
Use this for standalone cross-file tasks or when the user asks for Codex delegation. Follow the owning workflow when another orchestrator is already handling delivery. For a quick one-file tweak, edit directly and run a targeted check.

1. Inspect relevant code, callers, tests and `.agents/wiki/` if present. Read the wiki index, pitfalls and generated component/module indexes as needed. Surface only unresolved product or boundary choices to the user.
2. Check that the brief in `prompt` stands alone:
   - **Goal and acceptance** — State expected behavior, edge cases and applicable compatibility requirements.
   - **Context and reuse** — List relevant paths, contracts and existing components/modules to extend or compose. Migrate callers away from superseded duplicate APIs within scope.
   - **Scope and `NEVER`** — Name owned paths, project redlines and explicit exclusions, including `NEVER edit .agents/wiki/**` when present.
   - **Verification and handoff** — Give the exact targeted test/typecheck command and a hard timeout of `<= 30s`. Ask for changed files, check results and any remaining blocker.
3. Give the user a one-line status update, then call `codex_delegate` (`cwd`, `prompt`; set `worktree: true` only when isolating parallel edits).
4. **Zero-polling wait**: Run the returned `waitCommand` via `run_command` (`WaitMsBeforeAsync: 5000`, `NotificationTimeoutSeconds: 600`).
   - Stop calling tools while waiting (or do read-only work only — never edit files concurrently in `workspace-write` mode).
   - `wait-job.mjs` streams every incremental Codex activity line (`cmd`, `files`, `msg`) and wakes you automatically on completion with `STATUS`, `SESSION_ID`, `MODIFIED_FILES`, and Codex's final reply.
5. Inspect `git status` and the full diff. Use one bounded integration check on affected paths and carry its result into the review below.
6. After review passes, have AGY refresh the existing wiki if the change affects entries or generated indexes. Use the workspace scanner if available.

---

## 3. Standalone End-of-Task Code Review Gate
Use this gate for standalone cross-file or core logic changes. Skip it for quick single-file tweaks and when independent cross-family sign-off already covers all changes in the exact candidate (commit and working diff).
1. Announce the review in one line. Use the author and the bounded verification result to route the independent review.
   - **Codex-authored changes**: AGY independently reviews the full diff and verification evidence from a different model family.
   - **AGY-authored changes**: Call `codex_review` with `cwd`, `scope: "uncommitted"` (or `scope: "base"` and the pre-change `baseBranch` for committed work), `verificationSummary`, and `focusPrompt` containing acceptance criteria and concrete risks. If `status: "running"`, run `waitCommand` via `run_command`.
2. For Codex-authored work, send proven blocking findings and bounded local checks to the **author's** `sessionId` via `codex_reply` (`async: true` for substantial work). For AGY-authored work, apply the targeted fixes directly. Verify and re-review the affected revision. Cap this loop at two fix attempts. If both fail, identify and test their shared assumption, then escalate to a stronger model or resolve the remaining product choice with the user. Report the verification and review result.

---

## 4. Swarm Thin Proxy Worker Bridge SOP (Used by `/codex-swarm`)
When `/codex-swarm` assigns a lightweight Swarm Worker (`gemini-3.8-flash-medium`) to run Codex as an **Author** or **Reviewer**, the worker acts as a **Thin Proxy** so Codex's lifecycle, live logs, and verdicts appear natively in Swarm UI (`open_board` Overview, Board thread, and Worker detail log):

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
   - `prompt`: self-contained Swarm brief with goal, acceptance criteria, spec/wiki links if they exist, owned files, reuse/NEVER rules, exact bounded domain check `<= 30s`, and an explicit exclusion for `.agents/wiki/**`.
3. **Stream & Wait**: Execute the returned `waitCommand` via `run_command` (`WaitMsBeforeAsync: 5000`, `NotificationTimeoutSeconds: 600`). Save `SESSION_ID`, `JOB_ID`, `MODIFIED_FILES`, and Codex's reply.
4. **Land in Share Workspace & Handoff**:
   - Inspect `git status --short` and `git diff --stat`. If running in `workspace: "share"`, create a clean commit on your share branch as required by the Swarm brief.
   - Call `post_message` to `@<reviewer-name>` starting with `[done]` (include `Round 1/2`, `jobId`, `sessionId`, `git diff --stat`, local test result, and Codex's concise summary).
5. **Round 2 Fix (if `CHANGES_REQUESTED`)**:
   - Post `[codex:round2] 收到审阅意见，续接 Codex session=<sessionId> 定向修复。`
   - Call `codex_reply` (`cwd`, `sessionId`, `workerName`, `async: true`, `prompt` containing the exact `[Blocker]`/`[Major]` findings and bounded local test command), wait via `waitCommand`, commit if in `share`, and post `[done] Round 2/2` back to `@<reviewer-name>`.
   - If Codex fails/crashes or Round 2 still cannot resolve a spec conflict, stop and `@coordinator [ESCALATE]`.

### B. `codex-reviewer` Proxy Flow (Cross-Family Review via Codex)
1. **Start notice**: Post `[codex:review-started]` with the round, candidate and review scope.
2. **Use the Single Bounded Integration Gate**: If assigned verification owner, run the affected typecheck and tests directly via `run_command` with one combined hard timeout of `<= 90s`. Share commands, status and concise errors. Otherwise consume the owner's result for this exact candidate. Pass the result as `verificationSummary`.
3. **Invoke `codex_review`**:
   - `cwd`: integration workspace root
   - `workerName`: your Swarm roster name (e.g., `codex-reviewer`)
   - `scope`: `"uncommitted"` (or `"base"` + `baseBranch` if changes are committed on a branch)
   - `verificationSummary`: the exact typecheck + affected test output from step 2
   - `focusPrompt`: acceptance criteria, relevant spec/wiki paths if present, and the `codex-swarm` proven-findings rubric. Require exact `file:line` and a triggering path or failed check for each `[Blocker]` or `[Major]`.
   - `async`: `true` (then wait via `waitCommand` so live review progress streams in your Worker detail view).
4. **Read Full Output & Publish Faithful Verdict to Swarm Board**:
   - **Never rely on truncated waiter output**: if `wait-job.mjs` truncates a long reply (`12,000` chars), call `read_file` on `LAST_MESSAGE_FILE` to inspect Codex's complete review.
   - **Never fabricate a numeric score**: Native `codex exec review` uses its own review rubric and may reply in prose without a score. Keep Codex's findings strictly faithful (never invent scores, invent findings, or drop findings), wrap them in a clean routing header:
     `### [Review Verdict | Round <1|2>/2] <PASS | CHANGES_REQUESTED | ESCALATE> (Verification: <PASS|FAIL> | jobId=<...> | sessionId=<...>)`
     followed by Codex's original findings verbatim.
   - **Routing gates (strict)**:
     - `PASS` **only** when bounded integration verification is **all-green** AND zero `[Blocker]`/`[Major]` findings (and score `>= 90` if Codex explicitly produced a numeric score):
       - Single-reviewer mode → `@wiki` (if `.agents/wiki/` exists) or `@coordinator`
       - Split cross-slice review mode (two reviewers covering separate slices) → `@coordinator` only (never wake `@wiki` until coordinator confirms **all** slice reviewers passed)
     - `CHANGES_REQUESTED` (Round 1 failing verification, any `[Blocker]`/`[Major]`, or explicit score `< 90`) → `@<author-name>`
     - `ESCALATE` (Round 2 still failing verification, any remaining `[Blocker]`/`[Major]`, or explicit score `< 90`) → `@coordinator [ESCALATE after 2 rounds]`

---

## 5. Troubleshooting
- **Setup and diagnostics**: From the plugin root, run `node bin/doctor.mjs` or add `--json`. It reports CLI discovery/version, Codex defaults, auth file presence, storage access, and Swarm Forge status.
- **Binary override**: Auto-discovers `codex` from `CODEX_BIN` → `PATH` → `~/.codex/plugins/.plugin-appserver/codex.exe` → `~/.codex/config.toml` → `WindowsApps`. Set `CODEX_BIN` to pin a specific build.
- **Stuck job**: Run `codex_job_status` (optionally filtered by `workerName`) to inspect `recentActivities`; terminate cleanly with `codex_job_cancel`.
