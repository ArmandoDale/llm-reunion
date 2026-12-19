// Claude Code SessionStart hook: records session start and starts LLM Reunion if it is not running.
// Prints nothing to stdout: anything a SessionStart hook prints enters Claude's context.
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, PORT, write, fromHook } from './lib/events.mjs';

function readStdin() {
  return new Promise((ok) => {
    if (process.stdin.isTTY) return ok('');
    let s = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { s += d; });
    process.stdin.on('end', () => ok(s));
    setTimeout(() => ok(s), 1500);
  });
}

function isRunning() {
  return new Promise((ok) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/ping', timeout: 500 }, (res) => {
      res.resume();
      ok(res.statusCode === 200);
    });
    req.on('error', () => ok(false));
    req.on('timeout', () => { req.destroy(); ok(false); });
  });
}

const text = await readStdin();
try {
  const p = text.trim() ? JSON.parse(text) : { hook_event_name: 'SessionStart' };
  write(fromHook(p));
} catch { /* unreadable payload: continue anyway */ }

if (!(await isRunning())) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true,
  });
  child.unref();
}
process.exit(0);
