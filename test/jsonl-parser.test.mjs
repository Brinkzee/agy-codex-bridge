import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCodexJsonl } from '../src/lib/jsonl-parser.mjs';

test('extracts thread_id, agent_message, usage and ignores non-JSON tracing lines', () => {
  const sample = [
    '{"type":"thread.started","thread_id":"01a24fad-1834-7a13-854f-4777e07a2400"}',
    '2026-12-07T08:44:35.258926Z ERROR codex_api::endpoint::responses_websocket: failed to connect',
    '{"type":"turn.started"}',
    '{"type":"error","message":"Reconnecting... 2/5 (unexpected status 403 Forbidden)"}',
    '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Falling back from WebSockets to HTTPS transport."}}',
    '{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"PONG"}}',
    '{"type":"turn.completed","usage":{"input_tokens":100,"output_tokens":6}}'
  ].join('\n');

  const parsed = parseCodexJsonl(sample);

  assert.equal(parsed.sessionId, '01a24fad-1834-7a13-854f-4777e07a2400');
  assert.equal(parsed.lastMessage, 'PONG');
  assert.deepEqual(parsed.usage, { input_tokens: 100, output_tokens: 6 });
  assert.equal(parsed.turnCompleted, true);
  assert.equal(parsed.fatalErrors.length, 0);
  assert.equal(parsed.warnings.length, 2);
});

test('keeps latest agent_message and summarizes tool/file activities', () => {
  const sample = [
    '{"type":"thread.started","session_id":"sess-123"}',
    '{"type":"item.completed","item":{"type":"command_execution","command":"npm test","exit_code":0}}',
    '{"type":"item.completed","item":{"type":"file_change","changes":[{"path":"src/a.js","kind":"update"}]}}',
    '{"type":"item.completed","item":{"type":"agent_message","text":"Initial note"}}',
    '{"type":"item.completed","item":{"type":"agent_message","text":"Final summary"}}'
  ].join('\n');

  const parsed = parseCodexJsonl(sample);

  assert.equal(parsed.sessionId, 'sess-123');
  assert.equal(parsed.lastMessage, 'Final summary');
  assert.equal(parsed.eventCount, 5);
  assert.ok(parsed.recentActivities.some((line) => line.includes('npm test')));
  assert.ok(parsed.recentActivities.some((line) => line.includes('src/a.js')));
});

test('captures fatal turn failure errors separately from transient reconnect warnings', () => {
  const sample = [
    '{"type":"thread.started","thread_id":"tid-err"}',
    '{"type":"error","message":"Authentication expired: please run codex login"}',
    '{"type":"turn.failed","error":{"message":"Quota exceeded"}}'
  ].join('\n');

  const parsed = parseCodexJsonl(sample);

  assert.equal(parsed.sessionId, 'tid-err');
  assert.deepEqual(parsed.fatalErrors, [
    'Authentication expired: please run codex login',
    'Quota exceeded'
  ]);
  assert.equal(parsed.warnings.length, 0);
});

test('retains full activities list beyond 8 items and deduplicates modifiedFiles', () => {
  const events = [
    '{"type":"thread.started","thread_id":"tid-many"}'
  ];
  for (let i = 1; i <= 10; i += 1) {
    events.push(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'command_execution', command: `step-${i}`, exit_code: 0 }
      })
    );
  }
  events.push(
    JSON.stringify({
      type: 'item.completed',
      item: {
        type: 'file_change',
        changes: [
          { path: 'src/api.ts', kind: 'update' },
          { path: 'src/db.ts', kind: 'create' }
        ]
      }
    }),
    JSON.stringify({
      type: 'item.completed',
      item: {
        type: 'file_change',
        changes: [{ path: 'src/api.ts', kind: 'update' }]
      }
    })
  );

  const parsed = parseCodexJsonl(events.join('\n'));

  assert.equal(parsed.activities.length, 12);
  assert.equal(parsed.recentActivities.length, 8);
  assert.equal(parsed.activities[0], 'cmd: step-1 (exit 0)');
  assert.equal(parsed.recentActivities[0], 'cmd: step-5 (exit 0)');
  assert.deepEqual(parsed.modifiedFiles, ['src/api.ts', 'src/db.ts']);
});

test('excludes failed file_change patches from modifiedFiles', () => {
  const sample = [
    JSON.stringify({
      type: 'item.completed',
      item: {
        type: 'file_change',
        status: 'failed',
        changes: [{ path: 'src/failed.ts', kind: 'update' }]
      }
    }),
    JSON.stringify({
      type: 'item.completed',
      item: {
        type: 'file_change',
        status: 'completed',
        changes: [
          { path: 'src/ok.ts', kind: 'update' },
          { path: 'src/partial-fail.ts', kind: 'update', status: 'failed' }
        ]
      }
    })
  ].join('\n');

  const parsed = parseCodexJsonl(sample);
  assert.deepEqual(parsed.modifiedFiles, ['src/ok.ts']);
});
