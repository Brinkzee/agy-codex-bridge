import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CodexBinaryNotFoundError, resolveCodexBinary } from '../src/lib/codex-bin.mjs';

const SETUP_HINT = '[Codex Bridge] Codex CLI missing. Set CODEX_BIN or install @openai/codex. Run node bin/doctor.mjs from the plugin directory for details.';

export function runSessionStart({ resolveBinary = resolveCodexBinary } = {}) {
  try {
    resolveBinary({ pathLookupTimeoutMs: 750 });
  } catch (error) {
    if (error instanceof CodexBinaryNotFoundError) {
      return { injectSteps: [{ systemMessage: { systemMessage: SETUP_HINT } }] };
    }
  }
  return {};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(runSessionStart()));
}
