#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createJobStore, resolveDefaultDataDir } from '../src/lib/job-store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const DEFAULT_DATA_DIR = resolveDefaultDataDir();

function parseArgs(argv) {
  const result = {
    jobId: null,
    dataDir: DEFAULT_DATA_DIR,
    timeoutSec: 1800,
    pollMs: 500
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--data-dir' && argv[i + 1]) {
      result.dataDir = argv[++i];
    } else if (arg.startsWith('--data-dir=')) {
      result.dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--timeout-sec' && argv[i + 1]) {
      result.timeoutSec = Number(argv[++i]);
    } else if (arg.startsWith('--timeout-sec=')) {
      result.timeoutSec = Number(arg.slice('--timeout-sec='.length));
    } else if (arg === '--poll-ms' && argv[i + 1]) {
      result.pollMs = Number(argv[++i]);
    } else if (arg.startsWith('--poll-ms=')) {
      result.pollMs = Number(arg.slice('--poll-ms='.length));
    } else if (!arg.startsWith('-') && !result.jobId) {
      result.jobId = arg;
    }
  }
  return result;
}

function formatActivityPrefix(job) {
  const sec = (job.elapsedMs / 1000).toFixed(0);
  return job.workerName ? `[${job.workerName} | ${sec}s]` : `[${sec}s]`;
}

function formatSummary(job) {
  const lines = [
    `JOB_ID: ${job.jobId}`,
    ...(job.workerName ? [`WORKER: ${job.workerName}`] : []),
    `STATUS: ${job.status}`,
    `SESSION_ID: ${job.sessionId || '(none)'}`,
    `ELAPSED_SEC: ${(job.elapsedMs / 1000).toFixed(1)}`,
    ...(job.modifiedFiles?.length ? [`MODIFIED_FILES: ${job.modifiedFiles.join(', ')}`] : []),
    `LAST_MESSAGE_FILE: ${job.lastMessagePath}`
  ];
  if (job.error) {
    lines.push(`ERROR: ${job.error}`);
  }
  if (job.reply) {
    const maxLen = 12000;
    const body =
      job.reply.length > maxLen
        ? `${job.reply.slice(0, maxLen)}\n...[truncated; full output in ${job.lastMessagePath}]`
        : job.reply;
    lines.push('--- REPLY ---', body);
  }
  return lines.join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.jobId) {
    process.stderr.write('Usage: wait-job.mjs <jobId> [--data-dir <dir>] [--timeout-sec <sec>]\n');
    process.exit(2);
  }

  const store = createJobStore({ dataDir: opts.dataDir, pluginRoot: PLUGIN_ROOT });
  const initial = store.getJob(opts.jobId);
  if (!initial) {
    process.stderr.write(`Job not found: ${opts.jobId} (dataDir: ${opts.dataDir})\n`);
    process.exit(2);
  }

  const deadline = Date.now() + Math.max(1, opts.timeoutSec) * 1000;
  let printedCount = 0;

  const flushActivities = (job) => {
    const list = Array.isArray(job.activities) ? job.activities : job.recentActivities || [];
    if (printedCount >= list.length) return;
    const prefix = formatActivityPrefix(job);
    for (let i = printedCount; i < list.length; i += 1) {
      process.stdout.write(`${prefix} ${list[i]}\n`);
    }
    printedCount = list.length;
  };

  while (true) {
    const job = store.getJob(opts.jobId);
    if (!job) {
      process.stderr.write(`Job disappeared: ${opts.jobId}\n`);
      process.exit(2);
    }

    flushActivities(job);

    if (job.status !== 'running') {
      process.stdout.write(`${formatSummary(job)}\n`);
      process.exit(job.status === 'completed' ? 0 : 1);
    }

    if (Date.now() >= deadline) {
      process.stdout.write(`${formatSummary(job)}\n`);
      process.stderr.write(`Timed out waiting for job ${opts.jobId} after ${opts.timeoutSec}s\n`);
      process.exit(124);
    }

    await new Promise((r) => setTimeout(r, Math.max(50, opts.pollMs)));
  }
}

main().catch((err) => {
  process.stderr.write(`${err?.stack || err}\n`);
  process.exit(1);
});
