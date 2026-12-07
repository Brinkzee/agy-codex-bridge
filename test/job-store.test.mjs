import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  buildCodexArgs,
  createJobStore,
  killProcessTree,
  resolveDefaultDataDir
} from '../src/lib/job-store.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createFakeCodexScript(dir) {
  const scriptPath = path.join(dir, 'fake-codex.mjs');
  const code = `
import fs from 'node:fs';

const args = process.argv.slice(2);
const outIdx = args.indexOf('-o');
const outFile = outIdx !== -1 ? args[outIdx + 1] : null;
const mode = process.env.FAKE_CODEX_MODE || 'ok';
const delayMs = Number(process.env.FAKE_CODEX_DELAY_MS || '0');
const threadId = process.env.FAKE_CODEX_THREAD_ID || 'thread-abc-123';

let stdinText = '';
if (args[args.length - 1] === '-') {
  stdinText = fs.readFileSync(0, 'utf8');
}

const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
emit({ type: 'thread.started', thread_id: threadId });
emit({ type: 'turn.started' });

const finish = () => {
  if (mode === 'fail') {
    emit({ type: 'turn.failed', error: { message: 'Simulated failure' } });
    process.stderr.write('fatal stderr line\\n');
    process.exit(2);
  }
  const reply = JSON.stringify({ args, stdinText });
  if (outFile) fs.writeFileSync(outFile, reply, 'utf8');
  emit({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: reply } });
  emit({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
  process.exit(0);
};

if (delayMs > 0) {
  setTimeout(finish, delayMs);
} else {
  finish();
}
`;
  fs.writeFileSync(scriptPath, code, 'utf8');
  return scriptPath;
}

test('buildCodexArgs builds clean flags for discuss, delegate, reply, and review', () => {
  const discuss = buildCodexArgs({
    kind: 'discuss',
    prompt: '分析一下',
    lastMessagePath: 'out.md',
    model: 'gpt-5',
    reasoningEffort: 'high'
  });
  assert.deepEqual(discuss.args, [
    'exec',
    '--json',
    '-o',
    'out.md',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '-m',
    'gpt-5',
    '-c',
    'model_reasoning_effort="high"',
    '-'
  ]);
  assert.equal(discuss.stdinPrompt, '分析一下');

  const delegate = buildCodexArgs({
    kind: 'delegate',
    prompt: 'Implement feature',
    lastMessagePath: 'out.md',
    worktree: true,
    addDirs: ['D:\\shared']
  });
  assert.ok(delegate.args.includes('--worktree'));
  assert.ok(delegate.args.includes('workspace-write'));
  assert.ok(delegate.args.includes('--add-dir'));

  const reply = buildCodexArgs({
    kind: 'reply',
    sessionId: 'tid-99',
    prompt: 'Follow up',
    lastMessagePath: 'out.md'
  });
  assert.equal(reply.args[0], 'exec');
  assert.equal(reply.args[1], 'resume');
  assert.ok(!reply.args.includes('--sandbox'));
  assert.equal(reply.args[reply.args.length - 2], 'tid-99');
  assert.equal(reply.args[reply.args.length - 1], '-');

  const reviewNative = buildCodexArgs({
    kind: 'review',
    scope: 'uncommitted',
    lastMessagePath: 'out.md'
  });
  assert.ok(reviewNative.args.includes('--uncommitted'));
  assert.equal(reviewNative.stdinPrompt, null);

  const reviewWithFocus = buildCodexArgs({
    kind: 'review',
    scope: 'uncommitted',
    focusPrompt: '重点查并发安全',
    lastMessagePath: 'out.md'
  });
  assert.ok(!reviewWithFocus.args.includes('--uncommitted'));
  assert.equal(reviewWithFocus.args[reviewWithFocus.args.length - 1], '-');
  assert.match(reviewWithFocus.stdinPrompt, /uncommitted/i);
  assert.match(reviewWithFocus.stdinPrompt, /重点查并发安全/);
});

test('runJob completes synchronously, preserves UTF-8 Chinese stdin, and records sessionId', async () => {
  const tmpDir = makeTempDir('codex-job-sync-');
  const fakeScript = createFakeCodexScript(tmpDir);
  const store = createJobStore({
    dataDir: tmpDir,
    pluginRoot: tmpDir,
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [fakeScript], source: 'mock' })
  });

  const res = await store.startJob({
    kind: 'discuss',
    cwd: tmpDir,
    prompt: '请评审这段“中文引号”与换行\n第二行',
    syncWaitMs: 5000
  });

  assert.equal(res.status, 'completed');
  assert.equal(res.sessionId, 'thread-abc-123');
  const payload = JSON.parse(res.reply);
  assert.equal(payload.stdinText, '请评审这段“中文引号”与换行\n第二行');
  assert.equal(store.listJobs().length, 1);
});

test('runJob smoothly downgrades to async running handle when syncWaitMs elapses', async () => {
  const tmpDir = makeTempDir('codex-job-async-');
  const fakeScript = createFakeCodexScript(tmpDir);
  const store = createJobStore({
    dataDir: tmpDir,
    pluginRoot: tmpDir,
    env: { ...process.env, FAKE_CODEX_DELAY_MS: '600' },
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [fakeScript], source: 'mock' })
  });

  const initial = await store.startJob({
    kind: 'discuss',
    cwd: tmpDir,
    prompt: 'Slow question',
    syncWaitMs: 120
  });

  assert.equal(initial.status, 'running');
  assert.ok(initial.jobId);
  assert.match(initial.waitCommand, /wait-job\.mjs/);

  const done = await store.waitForJob(initial.jobId, { timeoutMs: 4000, pollIntervalMs: 50 });
  assert.equal(done.status, 'completed');
  assert.equal(done.sessionId, 'thread-abc-123');
});

test('cancelJob terminates running process and marks status cancelled', async () => {
  const tmpDir = makeTempDir('codex-job-cancel-');
  const fakeScript = createFakeCodexScript(tmpDir);
  const store = createJobStore({
    dataDir: tmpDir,
    pluginRoot: tmpDir,
    env: { ...process.env, FAKE_CODEX_DELAY_MS: '10000' },
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [fakeScript], source: 'mock' })
  });

  const started = await store.startJob({
    kind: 'delegate',
    cwd: tmpDir,
    prompt: 'Long coding work',
    syncWaitMs: 0
  });
  assert.equal(started.status, 'running');

  const cancelled = await store.cancelJob(started.jobId);
  assert.equal(cancelled.status, 'cancelled');

  const statusAfter = store.getJob(started.jobId);
  assert.equal(statusAfter.status, 'cancelled');
});

test('records failed status and error details when codex exits non-zero', async () => {
  const tmpDir = makeTempDir('codex-job-fail-');
  const fakeScript = createFakeCodexScript(tmpDir);
  const store = createJobStore({
    dataDir: tmpDir,
    pluginRoot: tmpDir,
    env: { ...process.env, FAKE_CODEX_MODE: 'fail' },
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [fakeScript], source: 'mock' })
  });

  const res = await store.startJob({
    kind: 'discuss',
    cwd: tmpDir,
    prompt: 'Trigger error',
    syncWaitMs: 5000
  });

  assert.equal(res.status, 'failed');
  assert.equal(res.exitCode, 2);
  assert.match(res.error, /Simulated failure|fatal stderr/);
});

test('buildCodexArgs embeds verificationSummary for review jobs without conflicting scope flags', () => {
  const reviewVerified = buildCodexArgs({
    kind: 'review',
    scope: 'base',
    baseBranch: 'main',
    verificationSummary: 'tsc --noEmit: PASS; vitest: 14/14 passed (4.2s)',
    focusPrompt: 'Check strict-review 5 gates',
    lastMessagePath: 'out.md'
  });

  assert.ok(!reviewVerified.args.includes('--base'));
  assert.ok(!reviewVerified.args.includes('--uncommitted'));
  assert.equal(reviewVerified.args[reviewVerified.args.length - 1], '-');
  assert.match(reviewVerified.stdinPrompt, /git diff main\.\.\.HEAD/);
  assert.match(reviewVerified.stdinPrompt, /tsc --noEmit: PASS/);
  assert.match(reviewVerified.stdinPrompt, /Check strict-review 5 gates/);

  const reviewOnlyVerify = buildCodexArgs({
    kind: 'review',
    scope: 'uncommitted',
    verificationSummary: 'tsc --noEmit: 1 type error in src/a.ts:12',
    lastMessagePath: 'out.md'
  });
  assert.ok(!reviewOnlyVerify.args.includes('--uncommitted'));
  assert.equal(reviewOnlyVerify.args[reviewOnlyVerify.args.length - 1], '-');
  assert.match(reviewOnlyVerify.stdinPrompt, /1 type error in src\/a\.ts:12/);
});

test('supports workerName metadata, workerName filtering, and concurrent multi-store isolation', async () => {
  const sharedDataDir = makeTempDir('codex-job-multi-');
  const fakeScript = createFakeCodexScript(sharedDataDir);

  const storeA = createJobStore({
    dataDir: sharedDataDir,
    pluginRoot: sharedDataDir,
    env: { ...process.env, FAKE_CODEX_DELAY_MS: '120', FAKE_CODEX_THREAD_ID: 'tid-worker-a' },
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [fakeScript], source: 'mock' })
  });
  const storeB = createJobStore({
    dataDir: sharedDataDir,
    pluginRoot: sharedDataDir,
    env: { ...process.env, FAKE_CODEX_DELAY_MS: '80', FAKE_CODEX_THREAD_ID: 'tid-worker-b' },
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [fakeScript], source: 'mock' })
  });

  const [jobA, jobB] = await Promise.all([
    storeA.startJob({
      kind: 'delegate',
      cwd: sharedDataDir,
      workerName: 'codex-author-api',
      prompt: 'Build API',
      syncWaitMs: 0
    }),
    storeB.startJob({
      kind: 'review',
      cwd: sharedDataDir,
      workerName: 'codex-reviewer',
      scope: 'uncommitted',
      syncWaitMs: 0
    })
  ]);

  assert.equal(jobA.workerName, 'codex-author-api');
  assert.equal(jobB.workerName, 'codex-reviewer');
  assert.notEqual(jobA.jobId, jobB.jobId);

  const [doneA, doneB] = await Promise.all([
    storeB.waitForJob(jobA.jobId, { timeoutMs: 4000, pollIntervalMs: 30 }),
    storeA.waitForJob(jobB.jobId, { timeoutMs: 4000, pollIntervalMs: 30 })
  ]);

  assert.equal(doneA.status, 'completed');
  assert.equal(doneA.workerName, 'codex-author-api');
  assert.equal(doneB.status, 'completed');
  assert.equal(doneB.workerName, 'codex-reviewer');

  const apiJobs = storeA.listJobs({ limit: 10, workerName: 'codex-author-api' });
  assert.equal(apiJobs.length, 1);
  assert.equal(apiJobs[0].jobId, jobA.jobId);

  const allJobs = storeB.listJobs(10);
  assert.equal(allJobs.length, 2);
});

test('marks orphaned running job as failed when both child pid and ownerPid are dead', () => {
  const tmpDir = makeTempDir('codex-job-orphan-');
  const store = createJobStore({ dataDir: tmpDir, pluginRoot: tmpDir });
  const jobId = 'job_orphan_1';
  const dir = path.join(tmpDir, 'jobs', jobId);
  fs.mkdirSync(dir, { recursive: true });
  const eventsPath = path.join(dir, 'events.jsonl');
  const stderrPath = path.join(dir, 'stderr.log');
  const lastMessagePath = path.join(dir, 'last_message.md');
  fs.writeFileSync(eventsPath, '', 'utf8');
  fs.writeFileSync(stderrPath, 'owner crashed unexpectedly\n', 'utf8');
  fs.writeFileSync(
    path.join(dir, 'meta.json'),
    JSON.stringify({
      jobId,
      kind: 'delegate',
      workerName: 'codex-author-orphan',
      status: 'running',
      pid: 999999,
      ownerPid: 999998,
      cwd: tmpDir,
      sandbox: 'workspace-write',
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      eventsPath,
      stderrPath,
      lastMessagePath
    }),
    'utf8'
  );

  const view = store.getJob(jobId);
  assert.equal(view.status, 'failed');
  assert.match(view.error, /owner crashed unexpectedly/);
});

test('review mode pins read-only sandbox via config override', () => {
  const reviewNative = buildCodexArgs({
    kind: 'review',
    scope: 'uncommitted',
    lastMessagePath: 'out.md'
  });
  const cIdx = reviewNative.args.indexOf('-c');
  assert.ok(cIdx !== -1, 'expected -c flag for sandbox_mode');
  assert.equal(reviewNative.args[cIdx + 1], 'sandbox_mode="read-only"');

  const reviewFocus = buildCodexArgs({
    kind: 'review',
    scope: 'base',
    baseBranch: 'main',
    focusPrompt: 'Check security',
    lastMessagePath: 'out.md'
  });
  assert.ok(reviewFocus.args.includes('sandbox_mode="read-only"'));
});

test('cross-process cancelJob stays cancelled after owner finalize completes', async () => {
  const sharedDataDir = makeTempDir('codex-job-xcancel-');
  const fakeScript = createFakeCodexScript(sharedDataDir);

  const ownerStore = createJobStore({
    dataDir: sharedDataDir,
    pluginRoot: sharedDataDir,
    env: { ...process.env, FAKE_CODEX_DELAY_MS: '10000' },
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [fakeScript], source: 'mock' })
  });
  const externalStore = createJobStore({
    dataDir: sharedDataDir,
    pluginRoot: sharedDataDir,
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [fakeScript], source: 'mock' })
  });

  const started = await ownerStore.startJob({
    kind: 'delegate',
    cwd: sharedDataDir,
    workerName: 'codex-author-cancel',
    prompt: 'Long job',
    syncWaitMs: 0
  });

  const cancelled = await externalStore.cancelJob(started.jobId);
  assert.equal(cancelled.status, 'cancelled');

  // Wait for owner's close/finalize handler to finish writing meta.json
  const finalOwnerView = await ownerStore.waitForJob(started.jobId, { timeoutMs: 3000, pollIntervalMs: 30 });
  assert.equal(finalOwnerView.status, 'cancelled');
  assert.equal(externalStore.getJob(started.jobId).status, 'cancelled');
});

test('marks orphaned running job without pid as failed when ownerPid is dead', () => {
  const tmpDir = makeTempDir('codex-job-nopid-');
  const store = createJobStore({ dataDir: tmpDir, pluginRoot: tmpDir });
  const jobId = 'job_orphan_nopid';
  const dir = path.join(tmpDir, 'jobs', jobId);
  fs.mkdirSync(dir, { recursive: true });
  const eventsPath = path.join(dir, 'events.jsonl');
  const stderrPath = path.join(dir, 'stderr.log');
  const lastMessagePath = path.join(dir, 'last_message.md');
  fs.writeFileSync(eventsPath, '', 'utf8');
  fs.writeFileSync(stderrPath, '', 'utf8');
  fs.writeFileSync(
    path.join(dir, 'meta.json'),
    JSON.stringify({
      jobId,
      kind: 'delegate',
      status: 'running',
      pid: null,
      ownerPid: 999998,
      cwd: tmpDir,
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      eventsPath,
      stderrPath,
      lastMessagePath
    }),
    'utf8'
  );

  const view = store.getJob(jobId);
  assert.equal(view.status, 'failed');
});

test('does not crash host process when child exits before consuming large stdin', async () => {
  const tmpDir = makeTempDir('codex-job-epipe-');
  const exitEarlyScript = path.join(tmpDir, 'exit-early.mjs');
  fs.writeFileSync(exitEarlyScript, 'process.exit(1);\n', 'utf8');

  const store = createJobStore({
    dataDir: tmpDir,
    pluginRoot: tmpDir,
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [exitEarlyScript], source: 'mock' })
  });

  const hugePrompt = 'x'.repeat(256 * 1024);
  const res = await store.startJob({
    kind: 'review',
    cwd: tmpDir,
    verificationSummary: hugePrompt,
    syncWaitMs: 5000
  });

  assert.equal(res.status, 'failed');
  assert.equal(res.exitCode, 1);
});

test('monotonic cancelled.flag preserves cancelled status even if meta.json says completed', () => {
  const tmpDir = makeTempDir('codex-job-cancelflag-');
  const store = createJobStore({ dataDir: tmpDir, pluginRoot: tmpDir });
  const jobId = 'job_cancel_flag_1';
  const dir = path.join(tmpDir, 'jobs', jobId);
  fs.mkdirSync(dir, { recursive: true });
  const eventsPath = path.join(dir, 'events.jsonl');
  const stderrPath = path.join(dir, 'stderr.log');
  const lastMessagePath = path.join(dir, 'last_message.md');
  fs.writeFileSync(eventsPath, '', 'utf8');
  fs.writeFileSync(stderrPath, '', 'utf8');
  fs.writeFileSync(path.join(dir, 'cancelled.flag'), new Date().toISOString(), 'utf8');
  fs.writeFileSync(
    path.join(dir, 'meta.json'),
    JSON.stringify({
      jobId,
      kind: 'delegate',
      status: 'completed',
      pid: 12345,
      ownerPid: process.pid,
      cwd: tmpDir,
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      eventsPath,
      stderrPath,
      lastMessagePath
    }),
    'utf8'
  );

  const view = store.getJob(jobId);
  assert.equal(view.status, 'cancelled');
});

test('buildCodexArgs rejects incompatible --worktree + --ephemeral combination', () => {
  assert.throws(
    () =>
      buildCodexArgs({
        kind: 'delegate',
        prompt: 'Do work',
        worktree: true,
        ephemeral: true,
        lastMessagePath: 'out.md'
      }),
    /worktree.*ephemeral/i
  );
});

test('killProcessTree targets negative process group first on POSIX platforms', () => {
  const calls = [];
  killProcessTree(4321, 'linux', (pid, sig) => {
    calls.push([pid, sig]);
  });
  assert.deepEqual(calls, [[-4321, 'SIGTERM']]);

  const fallbackCalls = [];
  killProcessTree(4321, 'darwin', (pid, sig) => {
    fallbackCalls.push([pid, sig]);
    if (pid < 0) {
      const err = new Error('ESRCH');
      err.code = 'ESRCH';
      throw err;
    }
  });
  assert.deepEqual(fallbackCalls, [
    [-4321, 'SIGTERM'],
    [4321, 'SIGTERM']
  ]);
});

test('resolveDefaultDataDir avoids writing inside plugin root directory and normalizes relative overrides', () => {
  const dir = resolveDefaultDataDir({ homeDir: '/Users/alice', env: {} });
  assert.ok(path.isAbsolute(dir));
  assert.ok(dir.includes('plugin_data'));
  assert.ok(dir.includes('codex-bridge'));

  const relDir = resolveDefaultDataDir({ env: { CODEX_BRIDGE_DATA_DIR: './relative-codex-data' } });
  assert.ok(path.isAbsolute(relDir));
  assert.equal(relDir, path.resolve('./relative-codex-data'));
});

test('launches Windows npm .cmd shim cleanly (unwrapping JS target) and preserves literal % and & metacharacters', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows .cmd shim execution test only runs on win32');
    return;
  }
  const tmpDir = makeTempDir('codex cmd shim ');
  const fakeScript = createFakeCodexScript(tmpDir);

  // Case 1: Standard npm-style .cmd shim pointing to %dp0%\fake-codex.mjs (bypasses cmd.exe completely)
  const npmShim = path.join(tmpDir, 'codex.cmd');
  fs.writeFileSync(
    npmShim,
    '@ECHO off\r\n"%dp0%\\fake-codex.mjs" %*\r\n',
    'utf8'
  );

  const store = createJobStore({
    dataDir: tmpDir,
    pluginRoot: tmpDir,
    resolveBinary: () => ({ path: npmShim, source: 'path' })
  });

  const dangerousTitle = 'Fix %TEMP% & echo INJECTED | (test)';
  const res = await store.startJob({
    kind: 'review',
    cwd: tmpDir,
    scope: 'uncommitted',
    title: dangerousTitle,
    reasoningEffort: 'low',
    syncWaitMs: 5000
  });

  assert.equal(res.status, 'completed', `unexpected error: ${res.error}`);
  const payload = JSON.parse(res.reply);
  assert.ok(payload.args.includes(dangerousTitle), `title altered: ${JSON.stringify(payload.args)}`);
  assert.ok(payload.args.includes('model_reasoning_effort="low"'));

  // Case 2: Non-standard custom .cmd wrapper (runs via cmd.exe /d /v:off /s /c) must still preserve % and &
  const customShim = path.join(tmpDir, 'custom-codex.cmd');
  fs.writeFileSync(customShim, `@echo off\r\n"${process.execPath}" "${fakeScript}" %*\r\n`, 'utf8');
  const customStore = createJobStore({
    dataDir: tmpDir,
    pluginRoot: tmpDir,
    resolveBinary: () => ({ path: customShim, source: 'path' })
  });

  const res2 = await customStore.startJob({
    kind: 'review',
    cwd: tmpDir,
    scope: 'uncommitted',
    title: dangerousTitle,
    reasoningEffort: 'low',
    syncWaitMs: 5000
  });
  assert.equal(res2.status, 'completed', `unexpected custom cmd error: ${res2.error}`);
  const payload2 = JSON.parse(res2.reply);
  assert.ok(
    payload2.args.includes(dangerousTitle),
    `custom cmd altered title: ${JSON.stringify(payload2.args)}`
  );
  assert.ok(payload2.args.includes('model_reasoning_effort="low"'));
});
