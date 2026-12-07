import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function pickBestPathCandidate(candidates, platform = process.platform) {
  const cleaned = (Array.isArray(candidates) ? candidates : [])
    .map((line) => String(line || '').trim())
    .filter(Boolean);
  if (cleaned.length === 0) return null;

  if (platform === 'win32') {
    const exe = cleaned.find((p) => /\.exe$/i.test(p));
    if (exe) return exe;
    const com = cleaned.find((p) => /\.com$/i.test(p));
    if (com) return com;
    const batch = cleaned.find((p) => /\.(cmd|bat)$/i.test(p));
    if (batch) return batch;
    return null;
  }

  return cleaned[0];
}

function defaultPathLookup(platform, timeout) {
  try {
    const cmd = platform === 'win32' ? 'where.exe' : 'which';
    const raw = execFileSync(cmd, ['codex'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      ...(timeout ? { timeout, killSignal: 'SIGKILL', windowsHide: true } : {})
    });
    return pickBestPathCandidate(raw.split(/\r?\n/), platform);
  } catch {
    return null;
  }
}

function parseCodexCliPathFromToml(content) {
  if (!content) return null;
  const match = content.match(/^\s*CODEX_CLI_PATH\s*=\s*(['"])(.+?)\1\s*$/m);
  if (!match) return null;
  const quote = match[1];
  const rawVal = match[2];
  return quote === '"' ? rawVal.replace(/\\\\/g, '\\') : rawVal;
}

export class CodexBinaryNotFoundError extends Error {}

export function resolveCodexBinary(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? os.homedir();
  const existsSync = options.existsSync ?? fs.existsSync;
  const readFileSync = options.readFileSync ?? ((p) => fs.readFileSync(p, 'utf8'));
  const readdirSync = options.readdirSync ?? ((p) => fs.readdirSync(p));
  const pathLookup = options.pathLookup ?? (() => defaultPathLookup(platform, options.pathLookupTimeoutMs));
  const windowsAppsDir = options.windowsAppsDir ?? 'C:\\Program Files\\WindowsApps';

  const envBin = (env.CODEX_BIN || '').trim();
  if (envBin && existsSync(envBin)) {
    return { path: envBin, source: 'env' };
  }

  const fromPath = pathLookup();
  if (fromPath && existsSync(fromPath)) {
    return { path: fromPath, source: 'path' };
  }

  const binName = platform === 'win32' ? 'codex.exe' : 'codex';
  const appServerBin = path.join(homeDir, '.codex', 'plugins', '.plugin-appserver', binName);
  if (existsSync(appServerBin)) {
    return { path: appServerBin, source: 'plugin-appserver' };
  }

  const configToml = path.join(homeDir, '.codex', 'config.toml');
  if (existsSync(configToml)) {
    try {
      const parsed = parseCodexCliPathFromToml(readFileSync(configToml));
      if (parsed && existsSync(parsed)) {
        return { path: parsed, source: 'config-toml' };
      }
    } catch {
      // Ignore unreadable config.toml and continue fallback chain.
    }
  }

  if (platform === 'win32' && existsSync(windowsAppsDir)) {
    try {
      const entries = readdirSync(windowsAppsDir)
        .filter((name) => /^OpenAI\.Codex_\d/i.test(name))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const entry of entries) {
        const candidate = path.join(windowsAppsDir, entry, 'app', 'resources', 'codex.exe');
        if (existsSync(candidate)) {
          return { path: candidate, source: 'windowsapps' };
        }
      }
    } catch {
      // WindowsApps may deny listing depending on permissions; fall through cleanly.
    }
  }

  throw new CodexBinaryNotFoundError(
    'Unable to locate Codex CLI executable. Set CODEX_BIN env var, install `@openai/codex` globally, or verify Codex Desktop installation.'
  );
}
