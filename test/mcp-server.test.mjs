import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { createCodexMcpServer } from '../src/mcp/server.mjs';
import { createJobStore } from '../src/lib/job-store.mjs';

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
let stdinText = '';
if (args[args.length - 1] === '-') {
  stdinText = fs.readFileSync(0, 'utf8');
}
const reply = 'ECHO:' + (stdinText || args.join(' '));
if (outFile) fs.writeFileSync(outFile, reply, 'utf8');
process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'tid-mcp-1' }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: reply } }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 12, output_tokens: 4 } }) + '\\n');
process.exit(0);
`,
    'utf8'
  );
  return scriptPath;
}

test('initialize and tools/list expose all 6 codex-bridge tools', async () => {
  const tmpDir = makeTempDir('codex-mcp-list-');
  const store = createJobStore({ dataDir: tmpDir, pluginRoot: tmpDir });
  const server = createCodexMcpServer({ jobStore: store });

  const initRes = await server.handleRpcMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } }
  });
  assert.equal(initRes.result.serverInfo.name, 'codex-bridge');
  assert.equal(initRes.result.protocolVersion, '2025-03-26');

  const listRes = await server.handleRpcMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
    params: {}
  });
  const names = listRes.result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    'codex_delegate',
    'codex_discuss',
    'codex_job_cancel',
    'codex_job_status',
    'codex_reply',
    'codex_review'
  ]);
});

test('tools/call executes codex_discuss, codex_reply, codex_delegate, codex_review, and codex_job_status', async () => {
  const tmpDir = makeTempDir('codex-mcp-call-');
  const fakeScript = createFakeCodexScript(tmpDir);
  const store = createJobStore({
    dataDir: tmpDir,
    pluginRoot: tmpDir,
    resolveBinary: () => ({ path: process.execPath, prefixArgs: [fakeScript], source: 'mock' })
  });
  const server = createCodexMcpServer({ jobStore: store });

  const discussRes = await server.handleRpcMessage({
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/call',
    params: {
      name: 'codex_discuss',
      arguments: { cwd: tmpDir, prompt: '讨论架构方案' }
    }
  });
  assert.equal(discussRes.result.isError, undefined);
  const discussData = discussRes.result.structuredContent;
  assert.equal(discussData.status, 'completed');
  assert.equal(discussData.sessionId, 'tid-mcp-1');
  assert.match(discussData.reply, /ECHO:讨论架构方案/);

  const replyRes = await server.handleRpcMessage({
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: {
      name: 'codex_reply',
      arguments: { cwd: tmpDir, sessionId: discussData.sessionId, prompt: '继续追问边界条件' }
    }
  });
  assert.equal(replyRes.result.structuredContent.status, 'completed');
  assert.match(replyRes.result.structuredContent.reply, /继续追问边界条件/);

  const delegateRes = await server.handleRpcMessage({
    jsonrpc: '2.0',
    id: 12,
    method: 'tools/call',
    params: {
      name: 'codex_delegate',
      arguments: { cwd: tmpDir, prompt: '重构整个模块' }
    }
  });
  const delegated = delegateRes.result.structuredContent;
  assert.ok(delegated.jobId);
  assert.match(delegated.waitCommand, /wait-job\.mjs/);
  await store.waitForJob(delegated.jobId, { timeoutMs: 3000, pollIntervalMs: 30 });

  const statusRes = await server.handleRpcMessage({
    jsonrpc: '2.0',
    id: 13,
    method: 'tools/call',
    params: {
      name: 'codex_job_status',
      arguments: { jobId: delegated.jobId }
    }
  });
  assert.equal(statusRes.result.structuredContent.status, 'completed');

  const reviewRes = await server.handleRpcMessage({
    jsonrpc: '2.0',
    id: 14,
    method: 'tools/call',
    params: {
      name: 'codex_review',
      arguments: { cwd: tmpDir, scope: 'uncommitted' }
    }
  });
  assert.equal(reviewRes.result.structuredContent.status, 'completed');
  assert.match(reviewRes.result.structuredContent.reply, /--uncommitted/);

  const swarmDelegateRes = await server.handleRpcMessage({
    jsonrpc: '2.0',
    id: 15,
    method: 'tools/call',
    params: {
      name: 'codex_delegate',
      arguments: {
        cwd: tmpDir,
        workerName: 'codex-author-db',
        prompt: 'Add index migration'
      }
    }
  });
  const swarmJob = swarmDelegateRes.result.structuredContent;
  assert.equal(swarmJob.workerName, 'codex-author-db');
  assert.match(swarmDelegateRes.result.content[0].text, /workerName: codex-author-db/);
  await store.waitForJob(swarmJob.jobId, { timeoutMs: 3000, pollIntervalMs: 30 });

  const swarmReviewRes = await server.handleRpcMessage({
    jsonrpc: '2.0',
    id: 16,
    method: 'tools/call',
    params: {
      name: 'codex_review',
      arguments: {
        cwd: tmpDir,
        workerName: 'codex-reviewer',
        scope: 'uncommitted',
        verificationSummary: 'tsc PASS; vitest 8/8 PASS',
        focusPrompt: 'Apply strict-review scorecard'
      }
    }
  });
  assert.equal(swarmReviewRes.result.structuredContent.workerName, 'codex-reviewer');
  assert.match(swarmReviewRes.result.structuredContent.reply, /tsc PASS; vitest 8\/8 PASS/);

  const filteredListRes = await server.handleRpcMessage({
    jsonrpc: '2.0',
    id: 17,
    method: 'tools/call',
    params: {
      name: 'codex_job_status',
      arguments: { workerName: 'codex-author-db' }
    }
  });
  assert.equal(filteredListRes.result.structuredContent.jobs.length, 1);
  assert.equal(filteredListRes.result.structuredContent.jobs[0].workerName, 'codex-author-db');
  assert.match(filteredListRes.result.content[0].text, /worker=codex-author-db/);
});

test('stdio transport handles both newline-delimited JSON and Content-Length framing', async () => {
  const tmpDir = makeTempDir('codex-mcp-wire-');
  const store = createJobStore({ dataDir: tmpDir, pluginRoot: tmpDir });
  const server = createCodexMcpServer({ jobStore: store });

  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on('data', (c) => chunks.push(c.toString('utf8')));

  server.listen(input, output);

  // 1. NDJSON ping
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n');

  // 2. Content-Length framed ping
  const msg2 = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' });
  input.write(`Content-Length: ${Buffer.byteLength(msg2, 'utf8')}\r\n\r\n${msg2}`);

  await new Promise((r) => setTimeout(r, 80));
  const combined = chunks.join('');
  assert.match(combined, /"id":1/);
  assert.match(combined, /Content-Length:/);
  assert.match(combined, /"id":2/);
});
