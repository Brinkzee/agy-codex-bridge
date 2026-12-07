import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

import { resolveCodexBinary } from './codex-bin.mjs';
import { parseCodexJsonl } from './jsonl-parser.mjs';

export function resolveDefaultDataDir(options = {}) {
  const env = options.env ?? process.env;
  const envDir = (env.CODEX_BRIDGE_DATA_DIR || '').trim();
  if (envDir) return path.resolve(envDir);
  const homeDir = options.homeDir ?? os.homedir();
  if (homeDir) {
    return path.resolve(homeDir, '.gemini', 'antigravity', 'plugin_data', 'codex-bridge');
  }
  return path.resolve(os.tmpdir(), 'codex-bridge-data');
}

function resolveWindowsCmdShimTarget(cmdPath) {
  try {
    const content = fs.readFileSync(cmdPath, 'utf8');
    const dir = path.dirname(cmdPath);
    // Standard npm/pnpm/yarn Windows shims reference "%dp0%\...\<entry>.(js|mjs|cjs|exe)"
    const match = content.match(/"%(?:dp0|~dp0)%(?:\\|\/)([^"\r\n]+\.(?:m?js|cjs|exe))"/i);
    if (!match) return null;
    const target = path.resolve(dir, match[1]);
    if (!fs.existsSync(target)) return null;
    if (/\.exe$/i.test(target)) {
      return { command: target, prefixArgs: [] };
    }
    return { command: process.execPath, prefixArgs: [target] };
  } catch {
    return null;
  }
}

function escapeWinCmdArgForCmdExe(arg) {
  const s = String(arg);
  if (/[\r\n]/.test(s)) {
    throw new Error('Arguments passed to a Windows .cmd/.bat shim cannot contain newlines.');
  }
  if (!s) return '""';
  // Quote for C runtime argv, then escape cmd.exe metacharacters outside quotes and neutralize %.
  const cEscaped = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
  const quoted = `"${cEscaped}"`;
  // Inside cmd.exe /c, double quotes protect &|<>^() EXCEPT %VAR% expansion.
  // Replace % with ^% outside quotes by splitting around %: "a"^%"b" prevents env expansion
  // while keeping all other chars safely inside double quotes.
  return quoted.replace(/%/g, '"^%"');
}

export function buildSpawnCommand(binInfo, codexArgs, platform = process.platform, env = process.env) {
  const fullArgs = [...(binInfo.prefixArgs || []), ...codexArgs];
  if (
    platform === 'win32' &&
    (!binInfo.prefixArgs || binInfo.prefixArgs.length === 0) &&
    /\.(cmd|bat)$/i.test(binInfo.path)
  ) {
    const unwrapped = resolveWindowsCmdShimTarget(binInfo.path);
    if (unwrapped) {
      return {
        command: unwrapped.command,
        args: [...unwrapped.prefixArgs, ...fullArgs],
        spawnOptions: {}
      };
    }
    const comspec = env.ComSpec || 'cmd.exe';
    const commandLine = [
      escapeWinCmdArgForCmdExe(binInfo.path),
      ...fullArgs.map(escapeWinCmdArgForCmdExe)
    ].join(' ');
    return {
      command: comspec,
      args: ['/d', '/v:off', '/s', '/c', `"${commandLine}"`],
      spawnOptions: { windowsVerbatimArguments: true }
    };
  }
  return {
    command: binInfo.path,
    args: fullArgs,
    spawnOptions: {}
  };
}

export function isProcessAlive(pid) {
  if (!pid || typeof pid !== 'number' || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

export function killProcessTree(pid, platform = process.platform, killFn = process.kill) {
  if (!pid || typeof pid !== 'number' || pid <= 0) return;
  if (platform === 'win32') {
    try {
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore'
      });
      return;
    } catch {
      // Fallback to Node kill if taskkill fails or process already exited.
    }
  } else {
    try {
      killFn(-pid, 'SIGTERM');
      return;
    } catch {
      // Fall through to direct PID signal if not a process group leader.
    }
  }
  try {
    killFn(pid, 'SIGTERM');
  } catch {
    // Already dead.
  }
}

function writeJsonAtomic(filePath, data) {
  const text = JSON.stringify(data, null, 2);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, text, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup errors.
    }
    fs.writeFileSync(filePath, text, 'utf8');
  }
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function readTextSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function buildReviewScopeHeader(scope, baseBranch, commitSha) {
  if (scope === 'base' && baseBranch) {
    return `Review all code changes against base branch \`${baseBranch}\` (e.g., \`git diff ${baseBranch}...HEAD\`).`;
  }
  if (scope === 'commit' && commitSha) {
    return `Review all code changes introduced by commit \`${commitSha}\` (e.g., \`git show ${commitSha}\`).`;
  }
  return 'Review all uncommitted changes (staged, unstaged, and untracked files via `git status` and `git diff`) in the current repository.';
}

export function buildCodexArgs(spec) {
  const {
    kind,
    prompt = '',
    sessionId,
    sandbox,
    worktree = false,
    model,
    reasoningEffort,
    addDirs = [],
    images = [],
    scope = 'uncommitted',
    baseBranch,
    commitSha,
    focusPrompt,
    verificationSummary,
    title,
    ephemeral = false,
    lastMessagePath
  } = spec;

  if (worktree && ephemeral) {
    throw new Error('Cannot combine --worktree with --ephemeral (unsupported by Codex CLI).');
  }

  const extraOpts = [];
  if (model) extraOpts.push('-m', String(model));
  if (reasoningEffort) {
    extraOpts.push('-c', `model_reasoning_effort="${String(reasoningEffort)}"`);
  }
  if (ephemeral) extraOpts.push('--ephemeral');

  if (kind === 'discuss' || kind === 'delegate') {
    const resolvedSandbox = sandbox || (kind === 'discuss' ? 'read-only' : 'workspace-write');
    const args = [
      'exec',
      '--json',
      '-o',
      lastMessagePath,
      '--skip-git-repo-check',
      '--sandbox',
      resolvedSandbox
    ];
    if (worktree) args.push('--worktree');
    for (const dir of addDirs) {
      if (dir) args.push('--add-dir', String(dir));
    }
    for (const img of images) {
      if (img) args.push('-i', String(img));
    }
    args.push(...extraOpts, '-');
    return { args, stdinPrompt: String(prompt) };
  }

  if (kind === 'reply') {
    if (!sessionId) {
      throw new Error('sessionId is required for reply jobs');
    }
    const args = ['exec', 'resume', '--json', '-o', lastMessagePath, '--skip-git-repo-check'];
    if (sandbox) {
      args.push('-c', `sandbox_mode="${String(sandbox)}"`);
    }
    for (const img of images) {
      if (img) args.push('-i', String(img));
    }
    args.push(...extraOpts, String(sessionId), '-');
    return { args, stdinPrompt: String(prompt) };
  }

  if (kind === 'review') {
    const args = [
      'exec',
      'review',
      '--json',
      '-o',
      lastMessagePath,
      '--skip-git-repo-check',
      '-c',
      'sandbox_mode="read-only"'
    ];
    if (title) args.push('--title', String(title));
    args.push(...extraOpts);

    const trimmedFocus = typeof focusPrompt === 'string' ? focusPrompt.trim() : '';
    const trimmedVerify =
      typeof verificationSummary === 'string' ? verificationSummary.trim() : '';
    if (trimmedFocus || trimmedVerify) {
      // `codex exec review` rejects combining --uncommitted/--base/--commit with [PROMPT].
      const sections = [buildReviewScopeHeader(scope, baseBranch, commitSha)];
      if (trimmedVerify) {
        sections.push(`Bounded verification results (already executed by caller):\n${trimmedVerify}`);
      }
      if (trimmedFocus) {
        sections.push(`Focus & review instructions:\n${trimmedFocus}`);
      }
      const stdinPrompt = `${sections.join('\n\n')}\n`;
      args.push('-');
      return { args, stdinPrompt };
    }

    if (scope === 'base' && baseBranch) {
      args.push('--base', String(baseBranch));
    } else if (scope === 'commit' && commitSha) {
      args.push('--commit', String(commitSha));
    } else {
      args.push('--uncommitted');
    }
    return { args, stdinPrompt: null };
  }

  throw new Error(`Unsupported Codex job kind: ${kind}`);
}

export function buildWaitCommand(pluginRoot, dataDir, jobId) {
  const waitScript = path.join(pluginRoot, 'bin', 'wait-job.mjs').replace(/\\/g, '/');
  const normDataDir = String(dataDir).replace(/\\/g, '/');
  return `node "${waitScript}" "${jobId}" --data-dir "${normDataDir}"`;
}

export function createJobStore(options = {}) {
  if (!options.dataDir) throw new Error('createJobStore requires dataDir');
  const dataDir = path.resolve(options.dataDir);
  const pluginRoot = path.resolve(options.pluginRoot || path.resolve(dataDir, '..'));
  const resolveBinary = options.resolveBinary || (() => resolveCodexBinary());
  const env = options.env || process.env;
  const jobsRoot = path.join(dataDir, 'jobs');
  fs.mkdirSync(jobsRoot, { recursive: true });

  const activeChildren = new Map();
  const completionPromises = new Map();
  const cancelledIds = new Set();

  function jobDir(jobId) {
    return path.join(jobsRoot, jobId);
  }

  function metaPath(jobId) {
    return path.join(jobDir(jobId), 'meta.json');
  }

  function cancelMarkerPath(jobId) {
    return path.join(jobDir(jobId), 'cancelled.flag');
  }

  function isCancelledOnDisk(jobId) {
    return cancelledIds.has(jobId) || fs.existsSync(cancelMarkerPath(jobId));
  }

  function hydrateJobView(meta) {
    if (!meta) return null;
    const rawEvents = readTextSafe(meta.eventsPath);
    const parsed = parseCodexJsonl(rawEvents);
    const lastMessageFromFile = readTextSafe(meta.lastMessagePath).trim();
    const stderrText = readTextSafe(meta.stderrPath).trim();

    let status = meta.status;
    let error = meta.error || null;

    if (isCancelledOnDisk(meta.jobId)) {
      status = 'cancelled';
      if (!error) error = 'Cancelled by request';
    } else if (status === 'running' && !activeChildren.has(meta.jobId)) {
      const childDead = meta.pid ? !isProcessAlive(meta.pid) : true;
      const ownerAlive = Boolean(meta.ownerPid && isProcessAlive(meta.ownerPid));
      if (childDead && !ownerAlive) {
        status = parsed.turnCompleted ? 'completed' : 'failed';
        if (status === 'failed' && !error) {
          error = parsed.fatalErrors[0] || stderrText.slice(-800) || 'Codex process exited unexpectedly';
        }
      }
    }

    const reply = lastMessageFromFile || parsed.lastMessage || '';
    const sessionId = meta.sessionId || parsed.sessionId || null;
    const now = Date.now();
    const startedMs = meta.startedAt ? Date.parse(meta.startedAt) : now;
    const endMs = meta.finishedAt ? Date.parse(meta.finishedAt) : now;

    return {
      jobId: meta.jobId,
      kind: meta.kind,
      workerName: meta.workerName || null,
      status,
      pid: meta.pid,
      cwd: meta.cwd,
      sandbox: meta.sandbox,
      model: meta.model || null,
      sessionId,
      exitCode: meta.exitCode ?? null,
      elapsedMs: Math.max(0, endMs - startedMs),
      createdAt: meta.createdAt,
      finishedAt: meta.finishedAt || null,
      eventCount: parsed.eventCount,
      activities: parsed.activities,
      recentActivities: parsed.recentActivities,
      modifiedFiles: parsed.modifiedFiles,
      usage: parsed.usage,
      warnings: parsed.warnings,
      reply,
      error,
      waitCommand: buildWaitCommand(pluginRoot, dataDir, meta.jobId),
      lastMessagePath: meta.lastMessagePath
    };
  }

  function getJob(jobId) {
    const meta = readJsonSafe(metaPath(jobId));
    return hydrateJobView(meta);
  }

  function listJobs(limitOrOptions = 20) {
    if (!fs.existsSync(jobsRoot)) return [];
    const opts =
      typeof limitOrOptions === 'object' && limitOrOptions !== null
        ? limitOrOptions
        : { limit: limitOrOptions };
    const limit = Number.isFinite(Number(opts.limit)) ? Math.max(1, Number(opts.limit)) : 20;
    const workerFilter =
      typeof opts.workerName === 'string' && opts.workerName.trim()
        ? opts.workerName.trim()
        : null;

    const entries = fs.readdirSync(jobsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    const jobs = [];
    for (const entry of entries) {
      const view = getJob(entry.name);
      if (!view) continue;
      if (workerFilter && view.workerName !== workerFilter) continue;
      jobs.push(view);
    }
    jobs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return jobs.slice(0, limit);
  }

  async function startJob(spec) {
    const cwd = spec.cwd ? path.resolve(spec.cwd) : process.cwd();
    if (!fs.existsSync(cwd)) {
      throw new Error(`Working directory does not exist: ${cwd}`);
    }

    const binInfo = resolveBinary();
    const jobId = `job_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const dir = jobDir(jobId);
    fs.mkdirSync(dir, { recursive: true });

    const eventsPath = path.join(dir, 'events.jsonl');
    const stderrPath = path.join(dir, 'stderr.log');
    const lastMessagePath = path.join(dir, 'last_message.md');
    fs.writeFileSync(eventsPath, '', 'utf8');
    fs.writeFileSync(stderrPath, '', 'utf8');

    const { args: codexArgs, stdinPrompt } = buildCodexArgs({
      ...spec,
      lastMessagePath
    });
    const spawnSpec = buildSpawnCommand(binInfo, codexArgs, process.platform, env);

    const nowIso = new Date().toISOString();
    const workerName =
      typeof spec.workerName === 'string' && spec.workerName.trim()
        ? spec.workerName.trim()
        : null;
    const meta = {
      jobId,
      kind: spec.kind,
      workerName,
      status: 'running',
      pid: null,
      ownerPid: process.pid,
      cwd,
      sandbox:
        spec.sandbox ||
        (spec.kind === 'discuss' || spec.kind === 'review'
          ? 'read-only'
          : spec.kind === 'delegate'
            ? 'workspace-write'
            : null),
      model: spec.model || null,
      binaryPath: binInfo.path,
      binarySource: binInfo.source,
      sessionId: spec.sessionId || null,
      createdAt: nowIso,
      startedAt: nowIso,
      finishedAt: null,
      exitCode: null,
      error: null,
      eventsPath,
      stderrPath,
      lastMessagePath
    };

    let eventsFd = null;
    let stderrFd = null;
    let fdsClosed = false;
    const closeFds = () => {
      if (fdsClosed) return;
      fdsClosed = true;
      if (eventsFd !== null) {
        try {
          fs.closeSync(eventsFd);
        } catch {
          // Ignore close errors.
        }
        eventsFd = null;
      }
      if (stderrFd !== null) {
        try {
          fs.closeSync(stderrFd);
        } catch {
          // Ignore close errors.
        }
        stderrFd = null;
      }
    };

    let child;
    try {
      eventsFd = fs.openSync(eventsPath, 'a');
      stderrFd = fs.openSync(stderrPath, 'a');
      child = spawn(spawnSpec.command, spawnSpec.args, {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
        ...spawnSpec.spawnOptions
      });
    } catch (err) {
      closeFds();
      writeJsonAtomic(metaPath(jobId), {
        ...meta,
        status: 'failed',
        finishedAt: new Date().toISOString(),
        error: err?.message || String(err)
      });
      throw err;
    }

    meta.pid = child.pid ?? null;
    if (isCancelledOnDisk(jobId)) {
      if (meta.pid) killProcessTree(meta.pid);
    } else {
      writeJsonAtomic(metaPath(jobId), meta);
    }
    activeChildren.set(jobId, child);

    child.stdout.on('data', (chunk) => {
      if (!fdsClosed) {
        try {
          fs.writeSync(eventsFd, chunk);
        } catch {
          // Ignore write errors after close.
        }
      }
    });
    child.stderr.on('data', (chunk) => {
      if (!fdsClosed) {
        try {
          fs.writeSync(stderrFd, chunk);
        } catch {
          // Ignore write errors after close.
        }
      }
    });

    child.stdin.on('error', () => {
      // Child may exit before reading a large stdin payload (EPIPE/EOF); handled via close/exitCode.
    });
    if (stdinPrompt !== null) {
      try {
        child.stdin.write(stdinPrompt, 'utf8');
      } catch {
        // Ignore synchronous pipe write error on early child exit.
      }
    }
    try {
      child.stdin.end();
    } catch {
      // Ignore end error on already-closed stdin.
    }

    const completion = new Promise((resolve) => {
      let finalized = false;
      const finalize = (exitCode, spawnErr) => {
        if (finalized) return;
        finalized = true;
        activeChildren.delete(jobId);
        closeFds();

        const rawEvents = readTextSafe(eventsPath);
        const parsed = parseCodexJsonl(rawEvents);
        const stderrText = readTextSafe(stderrPath).trim();
        const diskMeta = readJsonSafe(metaPath(jobId));

        const wasCancelled = isCancelledOnDisk(jobId) || diskMeta?.status === 'cancelled';
        let status = 'completed';
        let error = null;

        if (wasCancelled) {
          status = 'cancelled';
          error = diskMeta?.error || 'Cancelled by request';
        } else if (spawnErr) {
          status = 'failed';
          error = spawnErr.message;
        } else if (exitCode !== 0) {
          status = 'failed';
          error =
            parsed.fatalErrors.join('; ') ||
            stderrText.slice(-1200) ||
            `Codex exited with code ${exitCode}`;
        }

        const updated = {
          ...meta,
          status,
          exitCode: exitCode ?? null,
          sessionId: parsed.sessionId || meta.sessionId || null,
          finishedAt: new Date().toISOString(),
          error
        };
        writeJsonAtomic(metaPath(jobId), updated);
        resolve(hydrateJobView(updated));
      };

      child.once('error', (err) => finalize(null, err));
      child.once('close', (code) => finalize(code, null));
    });

    completionPromises.set(jobId, completion);
    completion.finally(() => {
      completionPromises.delete(jobId);
    });

    const syncWaitMs = Number(spec.syncWaitMs ?? 0);
    if (syncWaitMs > 0) {
      let timer = null;
      const raceResult = await Promise.race([
        completion.then((view) => ({ done: true, view })),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ done: false }), syncWaitMs);
        })
      ]);
      if (timer) clearTimeout(timer);
      if (raceResult.done) return raceResult.view;
      return getJob(jobId);
    }

    return getJob(jobId);
  }

  async function waitForJob(jobId, opts = {}) {
    const timeoutMs = Number(opts.timeoutMs ?? 60000);
    const pollIntervalMs = Number(opts.pollIntervalMs ?? 250);
    const deadline = Date.now() + timeoutMs;

    const inFlight = completionPromises.get(jobId);
    if (inFlight) {
      let timer = null;
      const res = await Promise.race([
        inFlight.then((view) => ({ done: true, view })),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ done: false }), timeoutMs);
        })
      ]);
      if (timer) clearTimeout(timer);
      return res.done ? res.view : getJob(jobId);
    }

    while (Date.now() < deadline) {
      const view = getJob(jobId);
      if (!view) return null;
      if (view.status !== 'running') return view;
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
    return getJob(jobId);
  }

  async function cancelJob(jobId) {
    const meta = readJsonSafe(metaPath(jobId));
    if (!meta) {
      throw new Error(`Job not found: ${jobId}`);
    }
    if (meta.status !== 'running') {
      return hydrateJobView(meta);
    }

    cancelledIds.add(jobId);
    try {
      fs.writeFileSync(cancelMarkerPath(jobId), new Date().toISOString(), 'utf8');
    } catch {
      // Ignore marker write error if directory was removed.
    }
    const updated = {
      ...meta,
      status: 'cancelled',
      finishedAt: new Date().toISOString(),
      error: 'Cancelled by request'
    };
    writeJsonAtomic(metaPath(jobId), updated);

    if (meta.pid) {
      killProcessTree(meta.pid);
    }
    const inFlight = completionPromises.get(jobId);
    if (inFlight) {
      await Promise.race([
        inFlight,
        new Promise((r) => setTimeout(r, 1500))
      ]);
    }
    return getJob(jobId);
  }

  return {
    dataDir,
    startJob,
    getJob,
    listJobs,
    waitForJob,
    cancelJob
  };
}
