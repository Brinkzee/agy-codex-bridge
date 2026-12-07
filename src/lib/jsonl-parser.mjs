const TRANSIENT_WARNING_PATTERNS = [
  /^Reconnecting\.\.\./i,
  /Falling back from WebSockets to HTTPS/i
];

function isTransientWarning(message) {
  if (!message) return false;
  return TRANSIENT_WARNING_PATTERNS.some((re) => re.test(message));
}

function summarizeItem(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.type === 'command_execution') {
    const cmd = typeof item.command === 'string' ? item.command : '';
    const exit = item.exit_code !== undefined ? ` (exit ${item.exit_code})` : '';
    return `cmd: ${cmd.slice(0, 120)}${exit}`;
  }
  if (item.type === 'file_change') {
    const paths = Array.isArray(item.changes)
      ? item.changes.map((c) => c?.path).filter(Boolean).slice(0, 5)
      : [];
    return `files: ${paths.join(', ') || 'modified'}`;
  }
  if (item.type === 'agent_message' && typeof item.text === 'string') {
    const singleLine = item.text.replace(/\s+/g, ' ').trim();
    return `msg: ${singleLine.slice(0, 120)}`;
  }
  return null;
}

export function parseCodexJsonl(rawText) {
  const result = {
    sessionId: null,
    lastMessage: '',
    usage: null,
    turnCompleted: false,
    eventCount: 0,
    activities: [],
    recentActivities: [],
    modifiedFiles: [],
    warnings: [],
    fatalErrors: []
  };
  const modifiedFileSet = new Set();

  if (!rawText) return result;

  const lines = String(rawText).split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) continue;

    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      continue;
    }

    if (!evt || typeof evt !== 'object') continue;
    result.eventCount += 1;

    if (evt.thread_id && !result.sessionId) {
      result.sessionId = String(evt.thread_id);
    } else if (evt.session_id && !result.sessionId) {
      result.sessionId = String(evt.session_id);
    }

    if (evt.type === 'turn.completed') {
      result.turnCompleted = true;
      if (evt.usage && typeof evt.usage === 'object') {
        result.usage = evt.usage;
      }
      continue;
    }

    if (evt.type === 'turn.failed') {
      const msg = evt.error?.message || evt.message || 'Codex turn failed';
      result.fatalErrors.push(String(msg));
      continue;
    }

    if (evt.type === 'error') {
      const msg = String(evt.message || evt.error?.message || 'Unknown error');
      if (isTransientWarning(msg)) {
        result.warnings.push(msg);
      } else {
        result.fatalErrors.push(msg);
      }
      continue;
    }

    if (evt.type === 'item.completed' && evt.item && typeof evt.item === 'object') {
      const item = evt.item;
      if (item.type === 'agent_message' && typeof item.text === 'string') {
        result.lastMessage = item.text;
      } else if (item.type === 'file_change' && Array.isArray(item.changes)) {
        const itemFailed = item.status === 'failed' || item.status === 'declined';
        if (!itemFailed) {
          for (const change of item.changes) {
            const changeFailed = change?.status === 'failed' || change?.status === 'declined';
            if (change?.path && !changeFailed) {
              const filePath = String(change.path);
              if (!modifiedFileSet.has(filePath)) {
                modifiedFileSet.add(filePath);
                result.modifiedFiles.push(filePath);
              }
            }
          }
        }
      } else if (item.type === 'error') {
        const msg = String(item.message || 'Unknown item error');
        if (isTransientWarning(msg)) {
          result.warnings.push(msg);
        } else {
          result.fatalErrors.push(msg);
        }
      }
      const summary = summarizeItem(item);
      if (summary) {
        result.activities.push(summary);
        result.recentActivities.push(summary);
        if (result.recentActivities.length > 8) {
          result.recentActivities.shift();
        }
      }
    }
  }

  return result;
}
