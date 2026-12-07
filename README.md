# Codex Bridge for Google Antigravity

<p align="center">
  <img src="./assets/logo.svg" alt="Codex Bridge Logo" width="112" height="112" />
</p>

<p align="center">
  <strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a>
</p>

**Codex Bridge** is a zero-dependency Google Antigravity (AGY) plugin that connects your Antigravity agent to your local **OpenAI Codex CLI** over a lightweight Stdio MCP server (`codex-bridge_codex`).

It enables:
- **Multi-turn technical discussions** (`codex_discuss` / `codex_reply`, read-only sandbox with persistent `sessionId`)
- **Zero-polling async coding delegation** (`codex_delegate` + `bin/wait-job.mjs` background waiter with live incremental activity logs)
- **Independent read-only code review** (`codex_review`, pinned to `sandbox_mode="read-only"` with optional `verificationSummary`)
- **Explicit `/codex-swarm` hybrid Swarm delivery** — mixes Antigravity models (Gemini / Claude) with Codex CLI **Thin Proxy Workers** so Codex progress, diff summaries, and review verdicts appear natively in the Antigravity Swarm UI, **without modifying any third-party plugin files** (including upstream `swarm-forge`).

---

## Prerequisites

1. **Node.js >= 20** (uses built-in `node:test`, zero runtime npm dependencies).
2. **Local OpenAI Codex CLI** installed and authenticated (via `npm i -g @openai/codex` or Codex Desktop app).
   - Binary auto-discovery order: `CODEX_BIN` env var → `PATH` (`.exe` preferred over `.cmd` on Windows) → `~/.codex/plugins/.plugin-appserver/codex(.exe)` → `CODEX_CLI_PATH` in `~/.codex/config.toml` → newest WindowsApps `OpenAI.Codex_*` package.
   - Model and reasoning effort default to your local `~/.codex/config.toml` unless overridden per tool call.

---

## Installation

### Option 1: Install via Antigravity CLI
```bash
agy plugin install https://github.com/Brinkzee/agy-codex-bridge
```

### Option 2: Manual Local Install
Clone or copy this directory into your global Antigravity plugins folder:

- **Windows (PowerShell)**:
  ```powershell
  git clone https://github.com/Brinkzee/agy-codex-bridge "$env:USERPROFILE\.gemini\config\plugins\codex-bridge"
  ```
- **macOS / Linux**:
  ```bash
  git clone https://github.com/Brinkzee/agy-codex-bridge ~/.gemini/config/plugins/codex-bridge
  ```

Reload or restart Antigravity (or toggle the plugin in **Customizations → Plugins**) and start a new conversation.

### Uninstall
Disable or uninstall from Antigravity **Customizations → Plugins**, or remove `~/.gemini/config/plugins/codex-bridge`. Runtime job logs (if any) are stored separately under `~/.gemini/antigravity/plugin_data/codex-bridge/`.

---

## Standalone Workflow

Codex Bridge bundles its delegation and hybrid review workflows. For a quick single-file tweak, AGY edits directly and runs a targeted check. For cross-file work that Codex Bridge owns, AGY inspects the code and any existing `.agents/wiki/`, announces the handoff in one line, and gives Codex a brief with acceptance criteria and reuse constraints. AGY waits through `waitCommand`, verifies the affected paths, and independently reviews Codex-authored changes from a different model family. AGY-authored cross-file changes use `codex_review` for independent review. Either path allows at most two targeted fix attempts.

```mermaid
flowchart TD
    A["Coding request"] --> B{"Which workflow owns it?"}
    B -->|"Quick single-file tweak"| C["AGY edit and local check"]
    B -->|"Cross-file work delegated to Codex"| D["Inspect, delegate, and wait"]
    D --> E["Bounded verification and AGY review"]
    B -->|"AGY-authored cross-file work"| I["Bounded verification and Codex review"]
    B -->|"Explicit /codex-swarm"| F["Align product boundaries and run hybrid Swarm"]
    F --> G["One integration gate and cross-family review"]
    B -->|"Existing workflow takes ownership"| H["Follow the owning workflow"]
```

In hybrid mode, reviewers require evidence for blocking findings and sign off on the exact integrated revision. AGY reuses sign-off that already covers every change on that revision across model families.

## Diagnostics

From the plugin directory, run:

```bash
node bin/doctor.mjs
node bin/doctor.mjs --json
```

The doctor reports Node support, the resolved Codex executable and a two-second version probe, top-level model and reasoning defaults from `~/.codex/config.toml`, and a boolean for `auth.json` presence. The storage check uses filesystem access to estimate writability at the default job directory or its nearest existing parent. It also reports `absent`, `enabled`, or `disabled` for Swarm Forge using local manifests and AGY settings. Exit code `1` indicates unsupported Node, an unavailable or unusable Codex CLI, or inaccessible job storage.

The root `hooks.json` runs `scripts/session-start.mjs` at session start with a five-second limit. It does read-only binary discovery and injects one setup hint when Codex is missing. A successful discovery returns `{}` to keep the conversation context clear. Unexpected hook errors also return `{}`.

---

## How to Use

Once enabled, just talk to your Antigravity agent naturally or invoke the bundled skills:

### 1. Multi-Turn Technical Discussion (Read-Only)
Ask Antigravity to consult Codex for a second opinion; follow-ups automatically reuse the returned `sessionId`:
> "Ask Codex to discuss the concurrency tradeoffs of this cache design and point out edge cases."

### 2. Delegate Long-Running Coding Tasks (Zero-Polling)
Hand off a cross-file refactor, backend feature, or tricky bugfix to Codex while AGY waits via `bin/wait-job.mjs`:
> "Delegate refactoring the payment retry pipeline to Codex and verify all unit tests pass."

### 3. Independent Read-Only Code Review
Request an end-of-task review against uncommitted changes, a base branch, or a specific commit:
> "Have Codex review all uncommitted changes before we wrap up."

### 4. Hybrid Swarm Delivery (`/codex-swarm`)
Explicitly launch a hybrid Swarm where frontend/UI slices default to Gemini 4, backend/refactor/debugging slices run on Codex Thin Proxy Workers (`codex-author-*`), and cross-family reviewers inspect the integrated diff — with live logs and verdicts visible directly in the native Swarm UI:
> `/codex-swarm Build the audit-log filter UI (Gemini) and query API + indexes (Codex), then run cross-family review.`

You can override any role inline (for example: `/codex-swarm Have Codex handle the refactor and use Claude/Gemini as reviewer`, or `/codex-swarm Have Gemini implement this feature and Codex review it`).

---

## Project Structure

```text
codex-bridge/
├── plugin.json                    # Antigravity plugin manifest & starter prompts
├── mcp_config.json                # Stdio MCP server registration (`codex-bridge_codex`)
├── package.json                   # Zero-dependency ESM package definition
├── hooks.json                     # AGY SessionStart hook (five-second limit)
├── assets/
│   └── logo.svg                   # 256x256 inline SVG plugin icon
├── rules/
│   └── AGENTS.md                  # Non-intrusive collaboration, isolation & review-dedup rules
├── skills/
│   ├── codex-collab/SKILL.md      # SOP for discuss, delegate, review & Proxy Worker bridge
│   └── codex-swarm/SKILL.md       # Explicit `/codex-swarm` hybrid Swarm coordinator skill
├── bin/
│   ├── doctor.mjs                 # Local environment diagnostics
│   └── wait-job.mjs               # Zero-polling background job waiter with incremental live logs
├── scripts/
│   └── session-start.mjs          # Read-only startup hint for a missing Codex binary
├── src/
│   ├── mcp/
│   │   └── server.mjs             # Zero-dependency Stdio MCP server exposing 6 tools
│   └── lib/
│       ├── codex-bin.mjs          # Cross-platform Codex CLI binary auto-discovery
│       ├── job-store.mjs          # Job persistence, sandbox pinning, Windows shim & POSIX pgid kill
│       └── jsonl-parser.mjs       # Fault-tolerant Codex `--json` event & file-change parser
└── test/                          # Built-in `node:test` unit and integration tests
    ├── codex-bin.test.mjs
    ├── doctor.test.mjs
    ├── job-store.test.mjs
    ├── jsonl-parser.test.mjs
    ├── mcp-server.test.mjs
    ├── session-start.test.mjs
    └── wait-job.test.mjs
```

---

## Exposed MCP Tools (`codex-bridge_codex`)

| Tool | Sandbox | Mode | Purpose |
| :--- | :--- | :--- | :--- |
| `codex_discuss` | `read-only` | Sync (auto-async after `syncWaitSec`) | Architecture critique, root-cause debate, second opinion |
| `codex_reply` | Inherits session | Sync or `async: true` | Continue an existing `sessionId` (multi-turn debate or Swarm Round 2 fixes) |
| `codex_delegate` | `workspace-write` (default) | Async (`jobId` + `waitCommand`) | Multi-file implementation, refactoring, debugging |
| `codex_review` | `read-only` (pinned) | Sync or `async: true` | Independent review of `uncommitted` / `base` / `commit` diffs with `verificationSummary` |
| `codex_job_status` | N/A | Immediate | Inspect a job by `jobId`, or list recent jobs filtered by `workerName` |
| `codex_job_cancel` | N/A | Immediate | Terminate a running job's process tree (`taskkill /T /F` on Windows, process group kill on POSIX) |

---

## Swarm Forge Zero-Invasion Coexistence (3 Compatibility Modes)

`codex-bridge` is designed to coexist seamlessly with unmodified upstream [swarm-forge](https://github.com/MICAHFANG/agy-swarm-forge) without touching any third-party plugin files or hijacking its default routing:

1. **Standalone (without `swarm-forge`)**: Use Codex directly for discussions, async coding delegation, read-only reviews, or invoke `/codex-swarm` on top of native Antigravity `/swarm`.
2. **Alongside unmodified upstream `swarm-forge` (enabled)**:
   - Ordinary requests and natural-language Swarm requests (such as `用 swarm 推进`), plus `/swarm-delivery`, retain upstream routing.
   - Invoke `/codex-swarm` whenever you want a hybrid Gemini + Codex Swarm; it reads and maintains the same workspace `.agents/wiki/` knowledge base (keeping AGY `scout` / `wiki` in charge of `.agents/wiki/**` and preventing duplicate end-of-task reviews on already-reviewed revisions).
3. **With `swarm-forge` installed but disabled**: Operates identically to Standalone mode.

---

## Configuration & Storage

| Environment Variable | Description |
| :--- | :--- |
| `CODEX_BIN` | Optional absolute path to pin a specific `codex` executable. |
| `CODEX_BRIDGE_DATA_DIR` | Override for fallback job storage. The MCP server uses `${PLUGIN_DATA}` when AGY supplies it. Otherwise it uses this override or `~/.gemini/antigravity/plugin_data/codex-bridge`. The doctor checks the fallback. |

---

## Development & Verification

```bash
node --test test/*.test.mjs
```

If you have the Antigravity CLI installed, validate the plugin package before publishing:

```bash
agy plugin validate --strict --json .
```

---

## Acknowledgements & License

- **Acknowledgements**: Inspired by and designed to complement [agy-swarm-forge](https://github.com/MICAHFANG/agy-swarm-forge) (cross-family Swarm engineering workflow, `.agents/wiki/` architecture knowledge base, and adversarial review discipline).
- **License**: Released under the [MIT License](./LICENSE).
