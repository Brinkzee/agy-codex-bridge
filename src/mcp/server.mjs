#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createJobStore, resolveDefaultDataDir } from '../lib/job-store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

function parseCliDataDir(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--data_dir=')) {
      const val = arg.slice('--data_dir='.length).trim();
      if (val && !val.includes('${')) return path.resolve(val);
    } else if ((arg === '--data_dir' || arg === '--data-dir') && argv[i + 1]) {
      const val = argv[i + 1].trim();
      if (val && !val.includes('${')) return path.resolve(val);
    }
  }
  return resolveDefaultDataDir();
}

const TOOL_DEFINITIONS = [
  {
    name: 'codex_discuss',
    title: 'Discuss with Codex (Read-Only)',
    description:
      'Consult local OpenAI Codex CLI in read-only sandbox mode to discuss architecture tradeoffs, root-cause hypotheses, or design edge cases. Returns sessionId for multi-turn codex_reply. Automatically upgrades to an async job handle (jobId + waitCommand) if it runs longer than syncWaitSec.',
    inputSchema: {
      type: 'object',
      required: ['cwd', 'prompt'],
      properties: {
        cwd: {
          type: 'string',
          description: 'Absolute path to the workspace/project root directory.'
        },
        prompt: {
          type: 'string',
          description: 'Question, technical context, or design options to discuss with Codex.'
        },
        workerName: {
          type: 'string',
          description: 'Optional Swarm worker roster name (e.g., "codex-author-api") for job attribution and log prefixes.'
        },
        model: {
          type: 'string',
          description: 'Optional Codex model override (defaults to ~/.codex/config.toml).'
        },
        reasoningEffort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh'],
          description: 'Optional model_reasoning_effort override.'
        },
        images: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional image file paths to attach to the prompt.'
        },
        syncWaitSec: {
          type: 'number',
          description: 'Max seconds to wait synchronously before returning an async job handle (default 120, max 300).'
        }
      }
    }
  },
  {
    name: 'codex_reply',
    title: 'Continue Codex Session',
    description:
      'Send a follow-up message to an existing Codex sessionId (via `codex exec resume`) for multi-turn discussions or follow-up coding instructions.',
    inputSchema: {
      type: 'object',
      required: ['cwd', 'sessionId', 'prompt'],
      properties: {
        cwd: {
          type: 'string',
          description: 'Absolute path to the workspace/project root directory.'
        },
        sessionId: {
          type: 'string',
          description: 'Session/thread ID returned by an earlier codex_* call.'
        },
        prompt: {
          type: 'string',
          description: 'Follow-up question, rebuttal, or additional task instruction.'
        },
        async: {
          type: 'boolean',
          description: 'If true, start asynchronously and return jobId + waitCommand immediately (default false).'
        },
        workerName: {
          type: 'string',
          description: 'Optional Swarm worker roster name for job attribution and log prefixes.'
        },
        model: { type: 'string' },
        reasoningEffort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh']
        },
        images: {
          type: 'array',
          items: { type: 'string' }
        },
        syncWaitSec: {
          type: 'number',
          description: 'Max seconds to wait synchronously when async is false (default 120, max 300).'
        }
      }
    }
  },
  {
    name: 'codex_delegate',
    title: 'Delegate Long Coding Task to Codex (Async)',
    description:
      'Launch a long-running coding, refactoring, or debugging task asynchronously in local Codex CLI. Returns jobId and waitCommand immediately; execute waitCommand via run_command to receive automatic wakeup on completion without polling.',
    inputSchema: {
      type: 'object',
      required: ['cwd', 'prompt'],
      properties: {
        cwd: {
          type: 'string',
          description: 'Absolute path to the workspace/project root directory.'
        },
        prompt: {
          type: 'string',
          description: 'Self-contained task brief: goal, target files/context, constraints, and verification commands.'
        },
        sandbox: {
          type: 'string',
          enum: ['workspace-write', 'read-only'],
          description: 'Sandbox policy (default: workspace-write).'
        },
        workerName: {
          type: 'string',
          description: 'Optional Swarm worker roster name (e.g., "codex-author-backend") for job attribution and log prefixes.'
        },
        worktree: {
          type: 'boolean',
          description: 'Run Codex in a managed isolated Git worktree (--worktree). Use when working in parallel.'
        },
        addDirs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Additional writable directories alongside cwd.'
        },
        images: {
          type: 'array',
          items: { type: 'string' }
        },
        model: { type: 'string' },
        reasoningEffort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh']
        }
      }
    }
  },
  {
    name: 'codex_review',
    title: 'Code Review via Codex',
    description:
      'Have Codex independently review code changes before task completion (default: uncommitted changes). Returns structured findings and sessionId for follow-up debate if needed.',
    inputSchema: {
      type: 'object',
      required: ['cwd'],
      properties: {
        cwd: {
          type: 'string',
          description: 'Absolute path to the repository root directory.'
        },
        scope: {
          type: 'string',
          enum: ['uncommitted', 'base', 'commit'],
          description: 'What changes to review (default: uncommitted).'
        },
        baseBranch: {
          type: 'string',
          description: 'Base branch name when scope is "base".'
        },
        commitSha: {
          type: 'string',
          description: 'Commit SHA when scope is "commit".'
        },
        focusPrompt: {
          type: 'string',
          description: 'Optional custom review focus, acceptance criteria, or risk checklist.'
        },
        verificationSummary: {
          type: 'string',
          description: 'Optional bounded verification output (e.g., tsc --noEmit and affected test results already run by the caller/proxy worker).'
        },
        workerName: {
          type: 'string',
          description: 'Optional Swarm worker roster name (e.g., "codex-reviewer") for job attribution and log prefixes.'
        },
        title: {
          type: 'string',
          description: 'Optional title shown in review summary.'
        },
        async: {
          type: 'boolean',
          description: 'If true, return jobId + waitCommand immediately (default false).'
        },
        model: { type: 'string' },
        reasoningEffort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh']
        },
        syncWaitSec: {
          type: 'number',
          description: 'Max seconds to wait synchronously when async is false (default 180, max 300).'
        }
      }
    }
  },
  {
    name: 'codex_job_status',
    title: 'Inspect Codex Job Status',
    description:
      'Check live status, progress activities, sessionId, and final reply for a Codex jobId; omit jobId to list recent jobs.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: {
          type: 'string',
          description: 'Job ID to inspect. Omit to list recent jobs.'
        },
        workerName: {
          type: 'string',
          description: 'Optional Swarm worker roster name filter when listing recent jobs.'
        },
        limit: {
          type: 'number',
          description: 'Max jobs to return when listing (default 10).'
        }
      }
    }
  },
  {
    name: 'codex_job_cancel',
    title: 'Cancel Running Codex Job',
    description: 'Terminate a running Codex job and its child process tree.',
    inputSchema: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: {
          type: 'string',
          description: 'Job ID to cancel.'
        }
      }
    }
  }
];

function clampSyncWaitMs(syncWaitSec, defaultSec) {
  const sec = Number.isFinite(Number(syncWaitSec)) ? Number(syncWaitSec) : defaultSec;
  return Math.max(0, Math.min(300, sec)) * 1000;
}

function toMcpJobView(job) {
  if (!job || typeof job !== 'object') return job;
  const { activities: _omitFullActivities, ...compact } = job;
  return compact;
}

function formatJobText(job) {
  const lines = [
    `jobId: ${job.jobId}`,
    `kind: ${job.kind}`,
    ...(job.workerName ? [`workerName: ${job.workerName}`] : []),
    `status: ${job.status}`,
    `sessionId: ${job.sessionId || '(pending)'}`,
    `elapsedSec: ${(job.elapsedMs / 1000).toFixed(1)}`
  ];
  if (job.modifiedFiles?.length) {
    lines.push(`modifiedFiles: ${job.modifiedFiles.join(', ')}`);
  }
  if (job.status === 'running') {
    lines.push(
      `waitCommand: ${job.waitCommand}`,
      'tip: Run waitCommand via run_command (WaitMsBeforeAsync=5000) to get automatic completion wakeup without polling.'
    );
    if (job.recentActivities?.length) {
      lines.push(`recentActivities:\n- ${job.recentActivities.join('\n- ')}`);
    }
  }
  if (job.error) {
    lines.push(`error: ${job.error}`);
  }
  if (job.reply) {
    lines.push('', '--- Codex Reply ---', job.reply);
  }
  return lines.join('\n');
}

function toolOk(text, structuredContent) {
  return {
    content: [{ type: 'text', text }],
    structuredContent
  };
}

function toolError(message) {
  return {
    isError: true,
    content: [{ type: 'text', text: String(message) }]
  };
}

export function createCodexMcpServer(options = {}) {
  const dataDir = options.dataDir || parseCliDataDir();
  const jobStore =
    options.jobStore || createJobStore({ dataDir, pluginRoot: PLUGIN_ROOT });

  async function callTool(name, args = {}) {
    try {
      if (name === 'codex_discuss') {
        if (!args.cwd || !args.prompt) {
          return toolError('codex_discuss requires both `cwd` and `prompt`.');
        }
        const job = await jobStore.startJob({
          kind: 'discuss',
          cwd: args.cwd,
          prompt: args.prompt,
          workerName: args.workerName,
          sandbox: 'read-only',
          model: args.model,
          reasoningEffort: args.reasoningEffort,
          images: args.images,
          syncWaitMs: clampSyncWaitMs(args.syncWaitSec, 120)
        });
        return toolOk(formatJobText(job), toMcpJobView(job));
      }

      if (name === 'codex_reply') {
        if (!args.cwd || !args.sessionId || !args.prompt) {
          return toolError('codex_reply requires `cwd`, `sessionId`, and `prompt`.');
        }
        const syncWaitMs = args.async ? 0 : clampSyncWaitMs(args.syncWaitSec, 120);
        const job = await jobStore.startJob({
          kind: 'reply',
          cwd: args.cwd,
          sessionId: args.sessionId,
          prompt: args.prompt,
          workerName: args.workerName,
          model: args.model,
          reasoningEffort: args.reasoningEffort,
          images: args.images,
          syncWaitMs
        });
        return toolOk(formatJobText(job), toMcpJobView(job));
      }

      if (name === 'codex_delegate') {
        if (!args.cwd || !args.prompt) {
          return toolError('codex_delegate requires both `cwd` and `prompt`.');
        }
        const job = await jobStore.startJob({
          kind: 'delegate',
          cwd: args.cwd,
          prompt: args.prompt,
          workerName: args.workerName,
          sandbox: args.sandbox || 'workspace-write',
          worktree: Boolean(args.worktree),
          addDirs: args.addDirs,
          images: args.images,
          model: args.model,
          reasoningEffort: args.reasoningEffort,
          syncWaitMs: 0
        });
        return toolOk(formatJobText(job), toMcpJobView(job));
      }

      if (name === 'codex_review') {
        if (!args.cwd) {
          return toolError('codex_review requires `cwd`.');
        }
        const syncWaitMs = args.async ? 0 : clampSyncWaitMs(args.syncWaitSec, 180);
        const job = await jobStore.startJob({
          kind: 'review',
          cwd: args.cwd,
          workerName: args.workerName,
          scope: args.scope || 'uncommitted',
          baseBranch: args.baseBranch,
          commitSha: args.commitSha,
          focusPrompt: args.focusPrompt,
          verificationSummary: args.verificationSummary,
          title: args.title,
          model: args.model,
          reasoningEffort: args.reasoningEffort,
          syncWaitMs
        });
        return toolOk(formatJobText(job), toMcpJobView(job));
      }

      if (name === 'codex_job_status') {
        if (args.jobId) {
          const job = jobStore.getJob(args.jobId);
          if (!job) return toolError(`Job not found: ${args.jobId}`);
          return toolOk(formatJobText(job), toMcpJobView(job));
        }
        const limit = Number.isFinite(Number(args.limit)) ? Math.max(1, Math.min(50, Number(args.limit))) : 10;
        const jobs = jobStore.listJobs({ limit, workerName: args.workerName }).map(toMcpJobView);
        const summary = jobs.length
          ? jobs
              .map((j) => {
                const workerTag = j.workerName ? ` worker=${j.workerName}` : '';
                return `- ${j.jobId} [${j.kind}]${workerTag} ${j.status} (${(j.elapsedMs / 1000).toFixed(1)}s) session=${j.sessionId || '-'}`;
              })
              .join('\n')
          : '(no Codex jobs recorded yet)';
        return toolOk(summary, { jobs });
      }

      if (name === 'codex_job_cancel') {
        if (!args.jobId) {
          return toolError('codex_job_cancel requires `jobId`.');
        }
        const job = await jobStore.cancelJob(args.jobId);
        return toolOk(formatJobText(job), toMcpJobView(job));
      }

      return toolError(`Unknown tool: ${name}`);
    } catch (err) {
      return toolError(err?.message || String(err));
    }
  }

  async function handleRpcMessage(msg) {
    if (!msg || typeof msg !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }

    const { id, method, params } = msg;
    const isNotification = id === undefined || id === null;

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return null;
    }

    if (method === 'ping') {
      return isNotification ? null : { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'initialize') {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested)
        ? requested
        : DEFAULT_PROTOCOL_VERSION;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false }
          },
          serverInfo: {
            name: 'codex-bridge',
            version: '1.0.0'
          }
        }
      };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: TOOL_DEFINITIONS }
      };
    }

    if (method === 'tools/call') {
      const res = await callTool(params?.name, params?.arguments || {});
      return {
        jsonrpc: '2.0',
        id,
        result: res
      };
    }

    if (method === 'resources/list') {
      return { jsonrpc: '2.0', id, result: { resources: [] } };
    }

    if (method === 'prompts/list') {
      return { jsonrpc: '2.0', id, result: { prompts: [] } };
    }

    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    };
  }

  function listen(input = process.stdin, output = process.stdout) {
    let buffer = Buffer.alloc(0);
    let inFlight = 0;
    let ended = false;

    const writeWire = (payload, useContentLength) => {
      const serialized = JSON.stringify(payload);
      if (useContentLength) {
        const byteLen = Buffer.byteLength(serialized, 'utf8');
        output.write(`Content-Length: ${byteLen}\r\n\r\n${serialized}`);
      } else {
        output.write(`${serialized}\n`);
      }
    };

    const checkExit = () => {
      if (ended && inFlight === 0 && input === process.stdin) {
        try {
          output.end(() => process.exit(0));
        } catch {
          process.exit(0);
        }
      }
    };

    const dispatchJson = (jsonStr, useContentLength) => {
      let parsed;
      try {
        parsed = JSON.parse(jsonStr);
      } catch {
        writeWire(
          { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
          useContentLength
        );
        return;
      }

      inFlight += 1;
      Promise.resolve()
        .then(async () => {
          if (Array.isArray(parsed)) {
            const responses = (
              await Promise.all(parsed.map((item) => handleRpcMessage(item)))
            ).filter(Boolean);
            if (responses.length > 0) writeWire(responses, useContentLength);
          } else {
            const response = await handleRpcMessage(parsed);
            if (response) writeWire(response, useContentLength);
          }
        })
        .catch(() => {})
        .finally(() => {
          inFlight -= 1;
          checkExit();
        });
    };

    const drain = () => {
      while (buffer.length > 0) {
        let start = 0;
        while (start < buffer.length && (buffer[start] === 10 || buffer[start] === 13)) {
          start += 1;
        }
        if (start > 0) {
          buffer = buffer.subarray(start);
          if (buffer.length === 0) break;
        }

        const headAscii = buffer.subarray(0, Math.min(buffer.length, 64)).toString('ascii');
        if (/^Content-Length:/i.test(headAscii)) {
          const sepIdx = buffer.indexOf('\r\n\r\n');
          if (sepIdx === -1) break;
          const headerText = buffer.subarray(0, sepIdx).toString('ascii');
          const m = headerText.match(/Content-Length:\s*(\d+)/i);
          if (!m) {
            buffer = buffer.subarray(sepIdx + 4);
            continue;
          }
          const bodyBytes = Number(m[1]);
          const bodyStart = sepIdx + 4;
          if (buffer.length < bodyStart + bodyBytes) break;
          const jsonText = buffer.subarray(bodyStart, bodyStart + bodyBytes).toString('utf8');
          buffer = buffer.subarray(bodyStart + bodyBytes);
          dispatchJson(jsonText, true);
          continue;
        }

        const nlIdx = buffer.indexOf(10);
        if (nlIdx === -1) break;
        const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
        buffer = buffer.subarray(nlIdx + 1);
        if (line) dispatchJson(line, false);
      }
    };

    input.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))]);
      drain();
    });

    input.on('end', () => {
      ended = true;
      checkExit();
    });

    output.on('error', () => {
      if (input === process.stdin) process.exit(0);
    });
  }

  return { handleRpcMessage, listen };
}

const isEntry = (() => {
  try {
    return process.argv[1] && path.resolve(process.argv[1]) === __filename;
  } catch {
    return false;
  }
})();

if (isEntry) {
  const server = createCodexMcpServer();
  server.listen(process.stdin, process.stdout);
}
