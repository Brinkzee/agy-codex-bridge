import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

import { resolveCodexBinary, pickBestPathCandidate } from '../src/lib/codex-bin.mjs';

test('prefers CODEX_BIN env override when file exists', () => {
  const customPath = 'D:\\tools\\codex.exe';
  const result = resolveCodexBinary({
    env: { CODEX_BIN: customPath },
    existsSync: (p) => p === customPath,
    pathLookup: () => 'C:\\from-path\\codex.exe',
    homeDir: 'C:\\Users\\Test',
    platform: 'win32'
  });

  assert.deepEqual(result, { path: customPath, source: 'env' });
});

test('uses PATH lookup when CODEX_BIN is unset', () => {
  const pathHit = 'C:\\npm\\codex.cmd';
  const result = resolveCodexBinary({
    env: {},
    existsSync: (p) => p === pathHit,
    pathLookup: () => pathHit,
    homeDir: 'C:\\Users\\Test',
    platform: 'win32'
  });

  assert.deepEqual(result, { path: pathHit, source: 'path' });
});

test('falls back to ~/.codex/plugins/.plugin-appserver/codex.exe', () => {
  const expected = path.join('C:\\Users\\Test', '.codex', 'plugins', '.plugin-appserver', 'codex.exe');
  const result = resolveCodexBinary({
    env: {},
    existsSync: (p) => p === expected,
    pathLookup: () => null,
    homeDir: 'C:\\Users\\Test',
    platform: 'win32'
  });

  assert.deepEqual(result, { path: expected, source: 'plugin-appserver' });
});

test('a timed-out PATH lookup still resolves the local Codex app-server binary', (t) => {
  const lookup = t.mock.method(childProcess, 'execFileSync', () => {
    throw Object.assign(new Error('PATH lookup stalled'), { code: 'ETIMEDOUT' });
  });
  syncBuiltinESMExports();
  t.after(() => {
    lookup.mock.restore();
    syncBuiltinESMExports();
  });

  const homeDir = path.resolve('fixture-home');
  const expected = path.join(homeDir, '.codex', 'plugins', '.plugin-appserver', 'codex.exe');
  const result = resolveCodexBinary({
    env: {},
    existsSync: (candidate) => candidate === expected,
    homeDir,
    platform: 'win32',
    pathLookupTimeoutMs: 750
  });

  assert.deepEqual(result, { path: expected, source: 'plugin-appserver' });
  assert.equal(lookup.mock.callCount(), 1);
  const [command, args, spawnOptions] = lookup.mock.calls[0].arguments;
  assert.equal(command, 'where.exe');
  assert.deepEqual(args, ['codex']);
  assert.equal(spawnOptions.timeout, 750);
});

test('falls back to CODEX_CLI_PATH parsed from ~/.codex/config.toml', () => {
  const configPath = path.join('C:\\Users\\Test', '.codex', 'config.toml');
  const tomlTarget = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1201\\app\\resources\\codex.exe';
  const result = resolveCodexBinary({
    env: {},
    existsSync: (p) => p === configPath || p === tomlTarget,
    readFileSync: (p) => {
      assert.equal(p, configPath);
      return `CODEX_CLI_PATH = '${tomlTarget}'\n`;
    },
    pathLookup: () => null,
    homeDir: 'C:\\Users\\Test',
    platform: 'win32'
  });

  assert.deepEqual(result, { path: tomlTarget, source: 'config-toml' });
});

test('falls back to newest WindowsApps OpenAI.Codex package', () => {
  const appsDir = 'C:\\Program Files\\WindowsApps';
  const oldBin = path.join(appsDir, 'OpenAI.Codex_26.1100.1.0_x64__abc', 'app', 'resources', 'codex.exe');
  const newBin = path.join(appsDir, 'OpenAI.Codex_26.1201.5006.0_x64__abc', 'app', 'resources', 'codex.exe');

  const result = resolveCodexBinary({
    env: {},
    existsSync: (p) => p === appsDir || p === oldBin || p === newBin,
    readFileSync: () => '',
    readdirSync: () => [
      'OpenAI.Codex_26.1100.1.0_x64__abc',
      'OpenAI.CodexPrimaryRuntime.v26-1205',
      'OpenAI.Codex_26.1201.5006.0_x64__abc'
    ],
    pathLookup: () => null,
    homeDir: 'C:\\Users\\Test',
    windowsAppsDir: appsDir,
    platform: 'win32'
  });

  assert.deepEqual(result, { path: newBin, source: 'windowsapps' });
});

test('throws actionable error when no codex binary is found', () => {
  assert.throws(
    () =>
      resolveCodexBinary({
        env: {},
        existsSync: () => false,
        readFileSync: () => '',
        readdirSync: () => [],
        pathLookup: () => null,
        homeDir: 'C:\\Users\\Test',
        platform: 'win32'
      }),
    /CODEX_BIN|@openai\/codex/
  );
});

test('pickBestPathCandidate on win32 prefers .exe over .cmd and skips extensionless unix shims', () => {
  const candidates = [
    'C:\\Users\\Test\\AppData\\Roaming\\npm\\codex',
    'C:\\Users\\Test\\AppData\\Roaming\\npm\\codex.cmd',
    'C:\\Tools\\codex.exe'
  ];
  assert.equal(pickBestPathCandidate(candidates, 'win32'), 'C:\\Tools\\codex.exe');

  const onlyNpm = [
    'C:\\Users\\Test\\AppData\\Roaming\\npm\\codex',
    'C:\\Users\\Test\\AppData\\Roaming\\npm\\codex.cmd'
  ];
  assert.equal(
    pickBestPathCandidate(onlyNpm, 'win32'),
    'C:\\Users\\Test\\AppData\\Roaming\\npm\\codex.cmd'
  );

  assert.equal(pickBestPathCandidate(['/usr/local/bin/codex'], 'darwin'), '/usr/local/bin/codex');
});
