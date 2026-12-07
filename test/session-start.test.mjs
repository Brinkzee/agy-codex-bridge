import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { runSessionStart } from '../scripts/session-start.mjs';
import { resolveCodexBinary } from '../src/lib/codex-bin.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

function readJson(file) {
  const bytes = fs.readFileSync(path.join(root, file));
  assert.notEqual(bytes.subarray(0, 3).toString('hex'), 'efbbbf', file);
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

test('root manifests are strict UTF-8 JSON and AGY SessionStart uses one five-second command', () => {
  const hooks = readJson('hooks.json');
  assert.deepEqual(Object.keys(hooks), ['codex-bridge-session-start']);
  assert.deepEqual(Object.keys(hooks['codex-bridge-session-start']), ['SessionStart']);
  const [handler] = hooks['codex-bridge-session-start'].SessionStart;
  assert.deepEqual(hooks['codex-bridge-session-start'].SessionStart, [handler]);
  assert.deepEqual(Object.keys(handler).sort(), ['command', 'timeout', 'type']);
  assert.equal(handler.type, 'command');
  assert.equal(handler.timeout, 5);
  assert.match(handler.command, /^node -e /);
  const allowed = [
    'name', 'displayName', 'version', 'author', 'homepage', 'repository',
    'description', 'logo', 'suggestedPrompts', 'disabled'
  ];
  assert.ok(Object.keys(readJson('plugin.json')).every((key) => allowed.includes(key)));
  assert.deepEqual(readJson('package.json').dependencies ?? {}, {});
  readJson('mcp_config.json');
});

test('startup produces no injection when the binary resolves and fails open on unexpected errors', () => {
  assert.deepEqual(runSessionStart({
    resolveBinary: (options) => {
      assert.ok(options.pathLookupTimeoutMs > 0 && options.pathLookupTimeoutMs < 5000);
      return { path: 'fake-codex', source: 'test' };
    }
  }), {});
  assert.deepEqual(runSessionStart({
    resolveBinary: () => { throw new Error('unexpected filesystem error'); }
  }), {});
});

test('missing binary injects one deterministic and actionable setup hint', () => {
  const resolveBinary = () => resolveCodexBinary({
    env: {},
    homeDir: '/fake-home',
    pathLookup: () => null,
    existsSync: () => false
  });
  const result = runSessionStart({ resolveBinary });
  assert.deepEqual(runSessionStart({ resolveBinary }), result);
  assert.equal(result.injectSteps.length, 1);
  const message = result.injectSteps[0].systemMessage.systemMessage;
  assert.match(message, /^\[Codex Bridge\]/);
  assert.match(message, /CODEX_BIN/);
  assert.match(message, /@openai\/codex/);
  assert.match(message, /node bin\/doctor\.mjs/);
  assert.doesNotMatch(message, /swarm|\/codex-swarm|\n/i);
});

test('configured hook works from plugin cwd and via both root environment variables', (t) => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge hook outside '));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const { command, timeout } = readJson('hooks.json')['codex-bridge-session-start'].SessionStart[0];
  for (const [cwd, pluginRoot, agyRoot] of [
    [root, '', ''],
    [outside, root, ''],
    [outside, '', root]
  ]) {
    const child = spawnSync(command, {
      shell: true,
      cwd,
      env: { ...process.env, PLUGIN_ROOT: pluginRoot, AGY_PLUGIN_ROOT: agyRoot, CODEX_BIN: process.execPath },
      input: '{"hookEventName":"SessionStart"}',
      encoding: 'utf8',
      timeout: timeout * 1000
    });
    assert.equal(child.status, 0, child.stderr || String(child.error));
    assert.equal(child.stderr, '');
    assert.equal(child.stdout.trim(), '{}');
  }
});

function launchFromFixture({ cwd, homeDir, candidate = '', geminiHome = '' }) {
  const settings = readJson('hooks.json')['codex-bridge-session-start'].SessionStart[0];
  const source = settings.command.match(/^node -e "([^"]+)"/)[1];
  const patchHome = 'require("node:os").homedir = () => ' + JSON.stringify(homeDir) + '; ';
  const result = spawnSync(process.execPath, ['-e', patchHome + source, candidate], {
    cwd,
    env: { ...process.env, PLUGIN_ROOT: '', AGY_PLUGIN_ROOT: '', GEMINI_HOME: geminiHome },
    encoding: 'utf8',
    timeout: settings.timeout * 1000
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}

function putLauncherFixture(dir, label) {
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts/session-start.mjs'),
    'export function runSessionStart() { return { selected: ' + JSON.stringify(label) + ' }; }\n');
}

test('launcher handles interpolated roots with spaces, home fallback, and missing or invalid scripts', (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge launcher '));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const installed = path.join(fixture, '.gemini/config/plugins/codex-bridge');
  const expanded = path.join(fixture, 'interpolated root');
  putLauncherFixture(installed, 'home');
  putLauncherFixture(expanded, 'expanded');
  const launch = (homeDir, candidate) => launchFromFixture({ cwd: fixture, homeDir, candidate });

  assert.deepEqual(launch(fixture, expanded), { selected: 'expanded' });
  const unexpanded = '$' + '{PLUGIN_ROOT}';
  assert.deepEqual(launch(fixture, unexpanded), { selected: 'home' });
  assert.deepEqual(launch(path.join(fixture, 'absent'), unexpanded), {});
  fs.writeFileSync(path.join(expanded, 'scripts/session-start.mjs'), 'throw new Error("fixture");');
  assert.deepEqual(launch(fixture, expanded), {});
});

test('launcher finds workspace and GEMINI_HOME installs before the default global directory', (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge launcher roots '));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const cwd = path.join(fixture, 'workspace');
  const geminiHome = path.join(fixture, 'custom Gemini home');
  const explicit = path.join(fixture, 'explicit plugin root');
  putLauncherFixture(path.join(fixture, '.gemini/config/plugins/codex-bridge'), 'global');
  putLauncherFixture(path.join(cwd, '.agents/plugins/codex-bridge'), 'workspace');
  putLauncherFixture(path.join(geminiHome, 'config/plugins/codex-bridge'), 'custom');
  putLauncherFixture(explicit, 'explicit');

  const options = { cwd, homeDir: fixture };
  assert.deepEqual(launchFromFixture({ ...options, geminiHome, candidate: explicit }), { selected: 'explicit' });
  assert.deepEqual(launchFromFixture({ ...options, geminiHome }), { selected: 'custom' });
  assert.deepEqual(launchFromFixture(options), { selected: 'workspace' });
});
