import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { createJobStore } from '../src/lib/job-store.mjs';

const execFileAsync = promisify(execFile);
const WAIT_SCRIPT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')),
  '..',
  'bin',
  'wait-job.mjs'
);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createFakeCodexScript(dir) {
  const scriptPath = path.join(dir, 'fake-codex.mjs');
  fs.writeFileSync(
    scriptPath,
    `
import fs from 'node:fs';
const args = process.argv.slice(2);
const outIdx = args.indexOf('-o');
const outFile = outIdx !== -1 ? args[outIdx + 1] : null;
const delayMs = Number(process.env.FAKE_DELAY_MS || '250');
const shouldFail = process.env.FAKE_FAIL === '1';
process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'tid-wait-1' }) + '\\n');
setTimeout(() => {
  if (shouldFail) {
    process.stdout.write(JSON.stringify({ type: 'turn.failed', error: { message: 'Build broken' } }) + '\\n');
    process.exit(1);
  }
  if (outFile) fs.writeFileSync(outFile, 'All refactoring completed.', 'utf8');
  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'All refactoring completed.' } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }) + '\\n');
  process.exit(0);
}, delayMs);
`,
    'utf8'
  );
  return scriptPath;
}

test('wait-job exits 0 and prints sessionId and reply when async job completes', async () => {
  const tmpDir = makeTempDir('codex-wait-ok-');
  const fakeScript = createFakeCodexScript(tmpDir);
  const store = createJobStore({
    dataDir: tmpDir,
    pluginRoot: path.resolve(WAIT_SCRIPT, '..', '..'),
    env: { ...process.env, FAKE_DELAY_MS: '300' },
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [fakeScript], source: 'mock' })
  });

  const job = await store.startJob({
    kind: 'delegate',
    cwd: tmpDir,
    prompt: 'Refactor module',
    syncWaitMs: 0
  });

  const { stdout } = await execFileAsync(process.execPath, [
    WAIT_SCRIPT,
    job.jobId,
    '--data-dir',
    tmpDir,
    '--poll-ms',
    '50'
  ]);

  assert.match(stdout, /STATUS:\s*completed/);
  assert.match(stdout, /SESSION_ID:\s*tid-wait-1/);
  assert.match(stdout, /All refactoring completed\./);
});

test('wait-job exits non-zero when job fails', async () => {
  const tmpDir = makeTempDir('codex-wait-fail-');
  const fakeScript = createFakeCodexScript(tmpDir);
  const store = createJobStore({
    dataDir: tmpDir,
    pluginRoot: path.resolve(WAIT_SCRIPT, '..', '..'),
    env: { ...process.env, FAKE_DELAY_MS: '200', FAKE_FAIL: '1' },
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [fakeScript], source: 'mock' })
  });

  const job = await store.startJob({
    kind: 'delegate',
    cwd: tmpDir,
    prompt: 'Fail task',
    syncWaitMs: 0
  });

  await assert.rejects(
    () =>
      execFileAsync(process.execPath, [
        WAIT_SCRIPT,
        job.jobId,
        '--data-dir',
        tmpDir,
        '--poll-ms',
        '50'
      ]),
    (err) => {
      assert.equal(err.code, 1);
      assert.match(err.stdout + err.stderr, /Build broken/);
      return true;
    }
  );
});

test('wait-job exits 2 when jobId does not exist', async () => {
  const tmpDir = makeTempDir('codex-wait-missing-');
  await assert.rejects(
    () => execFileAsync(process.execPath, [WAIT_SCRIPT, 'job_nonexistent', '--data-dir', tmpDir]),
    (err) => {
      assert.equal(err.code, 2);
      return true;
    }
  );
});

test('wait-job streams all incremental activities with workerName prefix and prints modifiedFiles', async () => {
  const tmpDir = makeTempDir('codex-wait-stream-');
  const scriptPath = path.join(tmpDir, 'stream-codex.mjs');
  fs.writeFileSync(
    scriptPath,
    `
import fs from 'node:fs';
const args = process.argv.slice(2);
const outIdx = args.indexOf('-o');
const outFile = outIdx !== -1 ? args[outIdx + 1] : null;
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
emit({ type: 'thread.started', thread_id: 'tid-stream-9' });
setTimeout(() => {
  // Emit two back-to-back events in one tick to verify zero dropped lines
  emit({ type: 'item.completed', item: { type: 'command_execution', command: 'npm test', exit_code: 0 } });
  emit({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'src/service.ts', kind: 'update' }] } });
}, 60);
setTimeout(() => {
  if (outFile) fs.writeFileSync(outFile, 'Streamed done.', 'utf8');
  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'Streamed done.' } });
  emit({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
  process.exit(0);
}, 220);
`,
    'utf8'
  );

  const store = createJobStore({
    dataDir: tmpDir,
    pluginRoot: path.resolve(WAIT_SCRIPT, '..', '..'),
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [scriptPath], source: 'mock' })
  });

  const job = await store.startJob({
    kind: 'delegate',
    cwd: tmpDir,
    workerName: 'codex-author-api',
    prompt: 'Implement endpoint',
    syncWaitMs: 0
  });

  const { stdout } = await execFileAsync(process.execPath, [
    WAIT_SCRIPT,
    job.jobId,
    '--data-dir',
    tmpDir,
    '--poll-ms',
    '40'
  ]);

  assert.match(stdout, /\[codex-author-api \| \d+s\] cmd: npm test \(exit 0\)/);
  assert.match(stdout, /\[codex-author-api \| \d+s\] files: src\/service\.ts/);
  assert.match(stdout, /WORKER:\s*codex-author-api/);
  assert.match(stdout, /MODIFIED_FILES:\s*src\/service\.ts/);
  assert.match(stdout, /Streamed done\./);
});
