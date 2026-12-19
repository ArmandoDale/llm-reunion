// Shared event log for LLM Reunion: a JSONL file, one line per event.
// Written by the server (Claude Code hooks), delegate.mjs (agy/claude agents), and start.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ROOT: the plugin folder (code, web pages). DATA_DIR: the user's data folder (event log, config),
// kept outside the plugin, which gets replaced on each update. LLM_REUNION_HOME overrides it.
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.LLM_REUNION_HOME ? path.resolve(process.env.LLM_REUNION_HOME) : path.join(os.homedir(), '.llm-reunion');
export const EVENTS_FILE = path.join(DATA_DIR, 'events.jsonl');
export const PORT = Number(process.env.LLM_REUNION_PORT) || 47900;

// agy (Antigravity CLI): on Windows the installer puts it in %LOCALAPPDATA%; elsewhere it is resolved from PATH.
const AGY_WINDOWS = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe') : '';
export const AGY = AGY_WINDOWS && fs.existsSync(AGY_WINDOWS) ? AGY_WINDOWS : 'agy';

/** Whether an executable is installed: an absolute path that exists, or a name found in the PATH. */
export function installed(command) {
  if (!command) return false;
  if (path.isAbsolute(command)) return fs.existsSync(command);
  const names = process.platform === 'win32' ? [command, `${command}.exe`, `${command}.cmd`] : [command];
  return (process.env.PATH || '').split(path.delimiter).filter(Boolean)
    .some((dir) => names.some((n) => fs.existsSync(path.join(dir, n))));
}

const MAX_TEXT = 20000;

// Truncates overly long strings at any nesting depth.
export function truncate(v, max = MAX_TEXT) {
  if (typeof v === 'string') {
    return v.length > max ? v.slice(0, max) + `\n…[truncated ${v.length - max} chars]` : v;
  }
  if (Array.isArray(v)) return v.map((x) => truncate(x, max));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = truncate(x, max);
    return o;
  }
  return v;
}

export function write(ev) {
  fs.mkdirSync(path.dirname(EVENTS_FILE), { recursive: true });
  const line = JSON.stringify({ t: new Date().toISOString(), ...truncate(ev) }) + '\n';
  fs.appendFileSync(EVENTS_FILE, line, 'utf8');
}

// Converts a Claude Code hook payload into a LLM Reunion event.
export function fromHook(p) {
  const ev = { source: 'claude', type: p.hook_event_name || 'Unknown' };
  const fields = {
    session_id: 'session',
    cwd: 'cwd',
    tool_name: 'tool',
    tool_input: 'input',
    tool_response: 'output',
    tool_use_id: 'tool_use_id',
    error: 'error',
    prompt: 'prompt',
    agent_id: 'agent_id',
    agent_type: 'agent',
    message: 'message',
    last_assistant_message: 'last_message',
    source: 'origin',
    reason: 'reason',
    trigger: 'trigger',
    notification_type: 'kind',
  };
  for (const [from, to] of Object.entries(fields)) {
    if (p[from] !== undefined && p[from] !== null && p[from] !== '') ev[to] = p[from];
  }
  return ev;
}
