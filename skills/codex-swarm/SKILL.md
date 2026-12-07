---
name: codex-swarm
description: >-
  Explicit hybrid Swarm coordinator combining Antigravity models (Gemini / Claude)
  and local OpenAI Codex CLI via Thin Proxy Workers so Codex activity and verdicts
  render natively in Swarm UI. Zero-invasion compatible with both standalone AGY
  Swarm and unmodified upstream swarm-forge (reuses .agents/wiki/ assets without
  modifying any third-party plugin files).
disable-model-invocation: true
---

# Hybrid Swarm Delivery with Codex (`codex-swarm`)

Use this skill only when the user explicitly invokes `/codex-swarm`. You are the sole coordinator for that run. Ordinary Swarm requests and `/swarm-delivery` retain their existing routing.

> **Prerequisite**: Load the built-in `swarm` skill first to follow native `swarm`, `post_message`, `read_board`, `swarm_wait`, and `open_board` rules.

---

## 1. Zero-Invasion Role Matrix & Cross-Family Rules

Default hybrid split (any explicit user override takes top priority):

| Role | Roster Name | Model / Carrier | `workspace` | Responsibility |
| :--- | :--- | :--- | :--- | :--- |
| **Coordinator (You)** | `coordinator` | Current session model | — | Scope/slice tasks, manage Swarm board, arbitrate conflicts, land & summarize |
| **Scout (Optional)** | `scout` | `gemini-3.8-flash-medium` | `inherit` | Read existing `.agents/wiki/` (if present) and codebase patterns to post reuse constraints & redlines |
| **Frontend / UI Author** | `author-<ui-slice>` | `gemini-4-hydrogen-high` (or `gemini-4-neon-high` for complex UI) | `share` if parallel, `inherit` if solo | UI components/variants, 4 UI states (Loading/Empty/Error/Normal), bounded local tests (`<= 30s`) |
| **Backend / Refactor / Debug Author (Codex)** | `codex-author-<slice>` | `gemini-3.8-flash-medium` Thin Proxy + `codex_delegate` | `share` if parallel, `inherit` if solo | Backend APIs, data layer, structural refactors, deep debugging; reuses Swarm `share` dir (`worktree: false`); Round 2 resumes via `codex_reply(sessionId)` |
| **Cross-Family Reviewer** | `reviewer` or `codex-reviewer` | See **Cross-Family Selection** below | `inherit` | Run the **single bounded integration verification** (`<= 90s`), review the integrated diff read-only, enforce 2-round cap |
| **Wiki Maintainer (If `.agents/wiki/` exists)** | `wiki` | Always AGY `gemini-3.8-flash-medium` | `inherit` | After landing & `PASS`, refresh `.agents/wiki/` graph/semantic entries & `PITFALLS.md` |

### Cross-Family Reviewer Selection (Zero Same-Family Blind Spot)
1. **Mixed Gemini + Codex authors**: Prefer a third-family reviewer across the full integrated diff (`claude-sonnet-5-5-high`, or `claude-opus-5-5-high` for high-risk auth/concurrency/core-hub changes).
   - If Claude quota is unavailable, run **split cross-slice review**: `codex-reviewer` reviews Gemini frontend slices + shared interface contracts, and `gemini-4-neon-high` reviews Codex backend slices + shared interface contracts. Both reviewers report to `@coordinator` only; **every `PASS` must apply to the same final integrated revision (`HEAD` SHA / diff)** — if any Round 2 fix alters a shared interface or another reviewer's scope, invalidate prior approvals in affected scopes. Each reviewer must explicitly sign off on the final revision. Reviewers with unchanged scopes may carry their verdict forward after confirming that the new diff leaves their scope and shared contracts intact.
2. **Gemini-only authors**: Default `claude-sonnet-5-5-high` / `claude-opus-5-5-high`, or `codex-reviewer` (Flash Proxy + `codex_review`) when user requests Codex review or Claude is unavailable.
3. **Codex-only authors**: Default `claude-sonnet-5-5-high` / `claude-opus-5-5-high`, or `gemini-4-neon-high` when Claude is unavailable (**never** assign `codex-reviewer` to review Codex-authored code).

---

## 2. Reusing `.agents/wiki/` & Upstream Assets Safely
This plugin never modifies upstream `swarm-forge` files:
- **If the workspace already has `.agents/wiki/`** (whether created by `swarm-forge` or manually):
  - Have `scout` or the coordinator read available entries in `.agents/wiki/`, including its index, pitfalls and generated component/module indexes.
  - Include an explicit rule in every Author brief: **never modify any file under `.agents/wiki/**`**.
  - After Phase 3 `PASS` and landing into the main workspace, wake `@wiki` (`gemini-3.8-flash-medium`) to refresh `_generated/` (using the workspace/plugin AST scanner if available) and incrementally update semantic entries and `PITFALLS.md` without altering any third-party plugin config.
- **If `.agents/wiki/` does not exist**: Omit the `wiki` worker and run cleanly on native AGY Swarm.

---

## 3. Execution Flow

### Phase 0 — Quick Boundary Alignment

- Quietly inspect the affected code, callers, tests and available wiki entries. Resolve technical facts from the workspace. Skip clarification when acceptance criteria are already clear.
- Use `ask_question` only for real product or UX choices, such as compatibility, retry behavior, or what the four UI states should show. Ask 1–3 concise questions per round. Put the preferred option first, prefix it with `(Recommended)`, and give a short reason.
- Record the settled behavior and acceptance criteria in the briefs, linking to an existing spec when available. Keep technical detail in the briefs. Give the user one short status line before starting the Swarm.

### Phase 1: Setup & Scoped Briefs
1. Name the swarm with `swarm{action: "title", title: "<concise goal>"}`.
2. Partition **strictly non-overlapping owned files** per Author.
3. Add workers with concise self-contained 6-field briefs (`JOB`, `INPUT & OWNED FILES`, `REUSE & NEVER`, `DONE WELL`, `HANDOFF`, `ESCALATE IF`). Include acceptance criteria, named components/modules to extend, shared contracts, out-of-bounds files, and the exact targeted check with a hard timeout of `<= 30s`. Migrate callers and remove superseded duplicate paths within scope while honoring supported compatibility contracts.
   - For every **`codex-author-<slice>`** worker, prepend:
     ```text
     ENGINE: Codex Thin Proxy — Load `codex-collab` (Section 4A). Never write business code yourself.
     1) Post `[codex:started]` to the Board.
     2) Call `codex_delegate(cwd=<your current workspace root>, workerName="<your roster name>", worktree=false, prompt=<full brief below>)`.
     3) Run the returned `waitCommand` via `run_command` (WaitMsBeforeAsync=5000, NotificationTimeoutSeconds=600) so live `[workerName | Ns]` logs stream in your Worker detail view.
     4) Inspect `git status --short` / `git diff --stat`, commit cleanly if in `workspace:"share"`, and post `[done]` with Round 1/2, jobId, sessionId, diff stat, local test result, and Codex summary to `@<reviewer-or-coordinator>`.
     5) On Round 2 fixes, call `codex_reply(sessionId, async:true, workerName="<your roster name>")` to retain Round 1 memory.
     ```
   - For **`codex-reviewer`**, prepend the following, and give every reviewer the rubric below and the identity of the verification owner:
     ```text
     ENGINE: Codex Thin Proxy Reviewer — Load `codex-collab` (Section 4B).
     1) Post `[codex:review-started]` to the Board.
     2) If assigned verification owner, run the bounded gate once in your shell on the integrated revision and share the result. Otherwise use the owner's result for that revision.
     3) Call `codex_review(cwd=<integration workspace>, workerName="codex-reviewer", scope="base", baseBranch="<BASE_REF>", verificationSummary=<exact check output>, focusPrompt=<acceptance criteria + rubric>, async:true)` when changes were landed as commits (always pass the pre-integration `<BASE_REF>` recorded by coordinator; use `scope="uncommitted"` only when all changes remain uncommitted), and wait via `waitCommand`.
     4) If waiter output is truncated, read `LAST_MESSAGE_FILE` in full. Never invent a numeric score if Codex replies in prose; publish a faithful structured verdict (`PASS` | `CHANGES_REQUESTED` | `ESCALATE`) with jobId, sessionId, verification status, and Codex's original findings.
     ```
4. End the launch turn with a brief status summary and `open_board` on its own final line.

### Phase 2: Parallel Implementation + Local Domain Tests Only
- Authors never run full-repo slow test suites or heavy builds; only targeted domain checks (`<= 30s`).
- Authors in `workspace: "share"` commit cleanly on their share branch before handoff.

### Phase 3: Integration + Bounded Verification + Adversarial Review (Max 2 Rounds)
1. **Record `BASE_REF=$(git rev-parse HEAD)` before integrating any author commits**, then land all author branches cleanly into the integration workspace and pass `BASE_REF` explicitly to reviewers (`scope: "base", baseBranch: "<BASE_REF>"`) so committed work is never skipped as a clean tree.
2. Identify the integrated candidate by commit and diff (including uncommitted changes). Assign **one verification owner** to run the gate once per changed candidate and share its result with every reviewer. Split reviewers reuse that result. Review read-only against `BASE_REF` or the full uncommitted diff, with callers and acceptance criteria in view.
3. **Strict verdict gates**:
   - `PASS` **only** when bounded integration verification is **all-green**, **zero `[Blocker]` / `[Major]`** findings (and score `>= 90` if a numeric rubric was produced), and all required reviewers have signed off on the **exact final integrated revision**.
   - **Round 1 not passing** → `CHANGES_REQUESTED` directly to `@<author-name>` (`codex-author-*` resumes via `codex_reply(sessionId)`).
   - **Round 2 still failing** → `@coordinator [ESCALATE after 2 rounds]`. Stop routine patching and **Attack the Premise**. Name the assumption both rounds relied on and test it against the actual contract, code path or failing check. Re-scope if that premise fails, then escalate to a stronger model or ask the user to resolve the remaining product decision.

#### Proven-Findings Review Rubric

Apply these checks with the brief, any available wiki, the integrated diff and affected callers. For each `[Blocker]` or `[Major]`, cite `file:line` and the triggering input, reachable call path or failing check. Use `[Nit]` for optional improvements. Pass on the evidence and keep any numeric score the reviewer actually gave.

| Gate | Evidence to check |
| --- | --- |
| Reuse and zero dual-track | Extend or compose existing components and modules. Follow callers to confirm they migrated off superseded duplicate APIs while supported compatibility still works. |
| Architecture and error/concurrency boundaries | Check responsibility and dependency direction, how errors and timeouts reach callers, and the effects of partial failures, retries, concurrent writes and cancellation where relevant. |
| Spec completeness and four UI states | Trace each acceptance criterion. For UI work, verify Loading, Empty, Error and Normal behavior, including retry or recovery where the brief calls for it. |
| Type and contract discipline | Validate external inputs at the boundary, keep shared types consistent across slices, and model mutually exclusive states explicitly. Check compatibility with existing callers and persisted data. |
| Single bounded integration verification | One owner runs the affected typecheck and tests with a combined hard timeout of `<= 90s`. Record commands, status and useful failure excerpts for the exact candidate. Treat a timeout or failed check as a failed gate. |

### Phase 4: Optional Wiki Refresh & Clean Delivery
1. If `.agents/wiki/` exists, wake `@wiki` after `PASS` to refresh `_generated/` and `PITFALLS.md`.
2. Verify all changes are landed in the main workspace before `kill`ing temporary `share` workers.
3. Report concisely to the user: slices & engines used (Gemini / Codex), key files changed, bounded verification result, and cross-family review verdict (do **not** run a redundant standalone `codex_review` on the same already-reviewed revision).
