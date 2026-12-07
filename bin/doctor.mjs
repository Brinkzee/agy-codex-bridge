#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { resolveCodexBinary } from '../src/lib/codex-bin.mjs';
import { buildSpawnCommand, resolveDefaultDataDir } from '../src/lib/job-store.mjs';

const PATH_LOOKUP_TIMEOUT_MS = 1000;
const VERSION_TIMEOUT_MS = 2000;

function readConfig(configPath, readFile) {
  const defaults = { model: null, model_reasoning_effort: null };
  try {
    // Mask comments and multiline strings before inspecting root-level assignments.
    const tokens = /#[^\r\n]*|"""(?:\\[\s\S]|"(?!"")|[^"\\])*(?:"{3,5}|$)|'''[\s\S]*?(?:'{3,5}|$)|"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*'/g;
    const content = readFile(configPath).replace(tokens, (token) => {
      if (token.startsWith('#')) return '';
      return token.startsWith('"""') || token.startsWith("'''") ? '?' : token;
    });
    for (const line of content.split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) break;
      const match = line.match(/^\s*(['"]?)(model|model_reasoning_effort)\1\s*=\s*(['"])([A-Za-z0-9][A-Za-z0-9._:/+-]{0,127})\3\s*$/);
      if (match) defaults[match[2]] = match[4];
    }
  } catch {
    // A missing or unreadable config leaves Codex's own defaults in effect.
  }
  return defaults;
}

function probeCodex({ env, homeDir, platform, resolveBinary, readFile, runVersion }) {
  let bin;
  try {
    bin = resolveBinary({
      env, homeDir, platform, readFileSync: readFile, pathLookupTimeoutMs: PATH_LOOKUP_TIMEOUT_MS
    });
  } catch {
    return { path: null, source: null, version: null, status: 'missing' };
  }

  const result = { path: bin.path, source: bin.source, version: null, status: 'version-failed' };
  try {
    const { command, args, spawnOptions } = buildSpawnCommand(bin, ['--version'], platform, env);
    const stdout = runVersion(command, args, {
      ...spawnOptions,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: VERSION_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      maxBuffer: 4096,
      windowsHide: true
    });
    const firstLine = stdout.trimStart().split(/\r?\n/, 1)[0].trimEnd();
    if (/^codex(?:-cli)? \d+\.\d+\.\d+(?:[-+][A-Za-z0-9.+-]+)?$/.test(firstLine)) {
      result.version = firstLine;
      result.status = 'ready';
    }
  } catch (error) {
    if (error.code === 'ETIMEDOUT') result.status = 'timeout';
  }
  return result;
}

function probeDataDir(env, homeDir, checkAccess) {
  const result = { path: null, writable: false, checkedPath: null };
  try {
    result.path = resolveDefaultDataDir({ env, homeDir });
    for (let dir = result.path; ; dir = path.dirname(dir)) {
      try {
        fs.lstatSync(dir);
      } catch (error) {
        if (['ENOENT', 'ENOTDIR'].includes(error.code) && path.dirname(dir) !== dir) continue;
        throw error;
      }
      result.checkedPath = dir;
      if (fs.statSync(dir).isDirectory()) {
        checkAccess(dir, fs.constants.W_OK | fs.constants.X_OK);
        result.writable = true;
      }
      break;
    }
  } catch {
    // Probe access without creating a directory or touching existing job data.
  }
  return result;
}

function detectSwarmForge(homeDir, cwd, readFile) {
  const readJson = (filename) => {
    try {
      return JSON.parse(readFile(filename).replace(/^\uFEFF/, ''));
    } catch {
      return null;
    }
  };
  const geminiConfig = path.join(homeDir, '.gemini', 'config');
  const manifest = [
    path.join(cwd, '.agents', 'plugins', 'swarm-forge', 'plugin.json'),
    path.join(geminiConfig, 'plugins', 'swarm-forge', 'plugin.json')
  ].map(readJson).find((candidate) => candidate?.name === 'swarm-forge');
  if (!manifest) return 'absent';
  const enabled = readJson(path.join(geminiConfig, 'config.json'))?.plugins?.['swarm-forge']?.enabled;
  if (typeof enabled === 'boolean') return enabled ? 'enabled' : 'disabled';
  return manifest.disabled === true ? 'disabled' : 'enabled';
}

export function runDoctor(options = {}) {
  const {
    env = process.env,
    homeDir = os.homedir(),
    cwd = process.cwd(),
    platform = process.platform,
    nodeVersion = process.versions.node,
    resolveBinary = resolveCodexBinary,
    readFile = (filename) => fs.readFileSync(filename, 'utf8'),
    runVersion = execFileSync,
    checkAccess = fs.accessSync
  } = options;
  const node = {
    version: nodeVersion,
    supported: Number(nodeVersion.match(/^v?(\d+)\./)?.[1]) >= 20
  };
  const codex = probeCodex({ env, homeDir, platform, resolveBinary, readFile, runVersion });
  const codexDir = path.join(homeDir, '.codex');
  const config = readConfig(path.join(codexDir, 'config.toml'), readFile);
  const authFileExists = fs.existsSync(path.join(codexDir, 'auth.json'));
  const dataDir = probeDataDir(env, homeDir, checkAccess);
  const swarmForge = detectSwarmForge(homeDir, cwd, readFile);

  return {
    ok: node.supported && codex.status === 'ready' && dataDir.writable,
    node,
    codex,
    config,
    authFileExists,
    dataDir,
    swarmForge
  };
}

function formatText({ node, codex, config, authFileExists, dataDir, swarmForge }) {
  const cli = codex.path ? codex.path + ' (' + codex.source + ')' : 'missing';
  const version = {
    ready: codex.version,
    missing: 'Set CODEX_BIN or install @openai/codex.',
    timeout: 'Version check timed out.',
    'version-failed': 'Version check failed. Try codex --version directly.'
  }[codex.status];
  const storage = dataDir.path ?? 'unresolved';
  const access = dataDir.writable ? 'writable by access check' : 'unwritable or inaccessible';
  const ancestor = dataDir.checkedPath && dataDir.checkedPath !== dataDir.path
    ? ' (checked ' + dataDir.checkedPath + ')' : '';
  return [
    'Codex Bridge doctor',
    'Node.js  ' + node.version + ' (' + (node.supported ? 'supported' : 'requires Node.js >= 20') + ')',
    'Codex CLI  ' + cli,
    'Version  ' + version,
    'Default model  ' + (config.model ?? 'unset'),
    'Default reasoning effort  ' + (config.model_reasoning_effort ?? 'unset'),
    'auth.json  ' + (authFileExists ? 'present' : 'absent') + ' (presence only)',
    'Data directory  ' + storage + ' — ' + access + ancestor,
    'Swarm Forge  ' + swarmForge
  ].join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 0 || (args.length === 1 && args[0] === '--json')) {
    const result = runDoctor();
    console.log(args[0] === '--json' ? JSON.stringify(result, null, 2) : formatText(result));
    process.exitCode = result.ok ? 0 : 1;
  } else if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node bin/doctor.mjs [--json]');
  } else {
    console.error('Usage: node bin/doctor.mjs [--json]');
    process.exitCode = 2;
  }
}
