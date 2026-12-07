import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { runDoctor } from '../bin/doctor.mjs';

const doctorPath = fileURLToPath(new URL('../bin/doctor.mjs', import.meta.url));

function fixture(t) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-doctor-'));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  return homeDir;
}

function put(homeDir, file, contents, options) {
  const target = path.join(homeDir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents, options);
  return target;
}

test('reports CLI version, top-level config defaults, auth presence, and storage without writes', (t) => {
  const homeDir = fixture(t);
  const config = put(homeDir, '.codex/config.toml', [
    'developer_instructions = """',
    'model = "embedded-model"',
    '[not_a_table]',
    '"""',
    '"model" = "openai/local-model" # overridden below only in a profile',
    "model_reasoning_effort = 'high'",
    'api_key = "fake-config-secret"',
    '[profiles.fast]',
    'model = "profile-model"',
    'model_reasoning_effort = "low"'
  ].join('\r\n'));
  const auth = put(homeDir, '.codex/auth.json', 'fake-auth-secret');
  const dataDir = path.join(homeDir, 'missing', 'jobs');
  const reads = [];
  const result = runDoctor({
    homeDir,
    nodeVersion: '20.0.0',
    env: { CODEX_BRIDGE_DATA_DIR: dataDir },
    resolveBinary: () => ({ path: 'fake-codex', source: 'test' }),
    runVersion: (command, args, options) => {
      assert.equal(command, 'fake-codex');
      assert.deepEqual(args, ['--version']);
      assert.ok(options.timeout > 0 && options.timeout < 5000);
      return 'codex-cli 1.2.3\r\nignored extra output';
    },
    readFile: (filename) => {
      reads.push(filename);
      return fs.readFileSync(filename, 'utf8');
    }
  });

  assert.deepEqual(result, {
    ok: true,
    node: { version: '20.0.0', supported: true },
    codex: { path: 'fake-codex', source: 'test', version: 'codex-cli 1.2.3', status: 'ready' },
    config: { model: 'openai/local-model', model_reasoning_effort: 'high' },
    authFileExists: true,
    dataDir: { path: dataDir, writable: true, checkedPath: homeDir },
    swarmForge: 'absent'
  });
  assert.ok(reads.includes(config));
  assert.ok(!reads.includes(auth));
  assert.equal(fs.existsSync(dataDir), false);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});

test('reports missing CLI and old Node, ignores profile-only settings, and handles a blocked data path', (t) => {
  const homeDir = fixture(t);
  put(homeDir, '.codex/config.toml', '[profiles.dev]\nmodel = "profile-only"\n');
  const blocker = put(homeDir, 'blocking-file', 'file');
  const dataDir = path.join(blocker, 'jobs');
  const result = runDoctor({
    homeDir,
    nodeVersion: '18.19.0',
    env: { CODEX_BRIDGE_DATA_DIR: dataDir },
    resolveBinary: () => { throw new Error('private resolver error'); },
    runVersion: () => assert.fail('missing CLI cannot be executed')
  });
  assert.equal(result.ok, false);
  assert.equal(result.node.supported, false);
  assert.deepEqual(result.codex, { path: null, source: null, version: null, status: 'missing' });
  assert.deepEqual(result.config, { model: null, model_reasoning_effort: null });
  assert.equal(result.authFileExists, false);
  assert.deepEqual(result.dataDir, { path: dataDir, writable: false, checkedPath: blocker });
  assert.doesNotMatch(JSON.stringify(result), /private resolver error/);
});

test('reports inaccessible and unresolvable storage without creating it', (t) => {
  const homeDir = fixture(t);
  const env = { CODEX_BRIDGE_DATA_DIR: homeDir };
  const options = { homeDir, env, resolveBinary: () => { throw new Error(); } };
  const inaccessible = runDoctor({
    ...options,
    checkAccess: (dir) => {
      assert.equal(dir, homeDir);
      throw Object.assign(new Error(), { code: 'EACCES' });
    }
  });
  assert.deepEqual(inaccessible.dataDir, { path: homeDir, writable: false, checkedPath: homeDir });
  const invalid = runDoctor({ ...options, env: { CODEX_BRIDGE_DATA_DIR: 5 } });
  assert.deepEqual(invalid.dataDir, { path: null, writable: false, checkedPath: null });
});

test('distinguishes timed-out and failed version probes and suppresses arbitrary output', (t) => {
  const homeDir = fixture(t);
  const options = {
    homeDir,
    env: {},
    resolveBinary: () => ({ path: 'fake-codex', source: 'test' })
  };
  const run = (runVersion) => runDoctor({ ...options, runVersion });
  for (const [runVersion, status] of [
    [() => { throw Object.assign(new Error('private stderr'), { code: 'ETIMEDOUT' }); }, 'timeout'],
    [() => { throw new Error('private stderr'); }, 'version-failed'],
    [() => 'private stdout', 'version-failed']
  ]) {
    const result = run(runVersion);
    assert.equal(result.ok, false);
    assert.equal(result.codex.status, status);
    assert.equal(result.codex.version, null);
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
  assert.equal(
    run(() => 'codex-cli 1.2.3').dataDir.path,
    path.join(homeDir, '.gemini/antigravity/plugin_data/codex-bridge')
  );
});

test('kills a hung version command after the bounded timeout', { timeout: 6000 }, (t) => {
  const homeDir = fixture(t);
  const result = runDoctor({
    homeDir,
    env: process.env,
    resolveBinary: () => ({
      path: process.execPath,
      prefixArgs: ['-e', 'setInterval(() => {}, 1000)', '--'],
      source: 'test'
    })
  });
  assert.equal(result.codex.status, 'timeout');
  assert.equal(result.ok, false);
});

test('detects Swarm Forge globally and in the current workspace using read-only manifests and settings', (t) => {
  const homeDir = fixture(t);
  const cwd = path.join(homeDir, 'workspace');
  const state = () => runDoctor({
    homeDir, cwd, env: {}, resolveBinary: () => { throw new Error(); }
  }).swarmForge;
  const manifest = '.gemini/config/plugins/swarm-forge/plugin.json';
  const workspaceManifest = 'workspace/.agents/plugins/swarm-forge/plugin.json';
  const settings = '.gemini/config/config.json';
  assert.equal(state(), 'absent');
  put(homeDir, settings, '{"plugins":{"swarm-forge":{"enabled":true}}}');
  assert.equal(state(), 'absent');
  put(homeDir, manifest, 'invalid JSON');
  assert.equal(state(), 'absent');
  put(homeDir, manifest, '{"name":"swarm-forge"}');
  assert.equal(state(), 'enabled');
  put(homeDir, settings, '{"plugins":{"swarm-forge":{"enabled":false}}}');
  assert.equal(state(), 'disabled');
  put(homeDir, settings, 'invalid JSON');
  assert.equal(state(), 'enabled');
  put(homeDir, manifest, '{"name":"swarm-forge","disabled":true}');
  assert.equal(state(), 'disabled');
  put(homeDir, workspaceManifest, '{"name":"swarm-forge"}');
  assert.equal(state(), 'enabled');
});

test('explicit AGY enablement overrides a manifest that defaults to disabled', (t) => {
  const homeDir = fixture(t);
  put(homeDir, '.gemini/config/plugins/swarm-forge/plugin.json',
    '{"name":"swarm-forge","disabled":true}');
  const status = (enabled) => {
    put(homeDir, '.gemini/config/config.json', JSON.stringify({
      plugins: { 'swarm-forge': { enabled } }
    }));
    return runDoctor({
      homeDir,
      cwd: homeDir,
      env: {},
      resolveBinary: () => { throw new Error(); }
    }).swarmForge;
  };

  assert.equal(status(true), 'enabled');
  assert.equal(status(false), 'disabled');
  assert.equal(status('true'), 'disabled');
});

test('CLI supports JSON and readable output using a fake version command on the host platform', (t) => {
  const homeDir = fixture(t);
  let bin;
  if (process.platform === 'win32') {
    put(homeDir, 'fake version.cjs', "console.log('codex-cli 9.8.7');");
    bin = put(homeDir, 'codex fixture.cmd', '@echo off\r\nnode "%~dp0%\\fake version.cjs" %*\r\n');
  } else {
    bin = put(homeDir, 'codex fixture', "#!/usr/bin/env node\nconsole.log('codex-cli 9.8.7');\n", { mode: 0o755 });
  }
  const run = (...args) => spawnSync(process.execPath, [doctorPath, ...args], {
    cwd: homeDir,
    env: { ...process.env, CODEX_BIN: bin, CODEX_BRIDGE_DATA_DIR: homeDir },
    encoding: 'utf8',
    timeout: 6000
  });
  const json = run('--json');
  assert.equal(json.status, 0, json.stderr || json.stdout);
  assert.equal(JSON.parse(json.stdout).codex.version, 'codex-cli 9.8.7');
  const readable = run();
  assert.equal(readable.status, 0, readable.stderr || readable.stdout);
  assert.match(readable.stdout, /Node\.js.+supported/);
  assert.match(readable.stdout, /codex-cli 9\.8\.7/);
  assert.match(readable.stdout, /auth\.json.+(?:present|absent)/);
  assert.match(readable.stdout, /Data directory.+writable/);
  assert.match(readable.stdout, /Swarm Forge/);
});
