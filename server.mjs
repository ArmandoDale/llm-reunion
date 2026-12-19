// LLM Reunion: local server that collects events and displays them in the pixel art page.
// Listens on 127.0.0.1 only. Start: node server.mjs  ->  http://127.0.0.1:47900
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, DATA_DIR, EVENTS_FILE, PORT, AGY, write, fromHook, truncate } from './lib/events.mjs';

import { readConfig, chooseEngine, engineAvailable } from './lib/config.mjs';
import { rulesData, updateRules } from './lib/rules.mjs';
import { MAX_CONFIG_BODY, getConfigData, originAllowed, saveConfig } from './lib/server-config.mjs';

const STARTED = `${Date.now()}-${process.pid}`;

const PUBLIC_DIR = path.join(ROOT, 'public');
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const MAX_IN_MEMORY = 50000;

fs.mkdirSync(path.dirname(EVENTS_FILE), { recursive: true });
if (!fs.existsSync(EVENTS_FILE)) fs.writeFileSync(EVENTS_FILE, '');

// ---- Continuous event log reader ---------------------------------------------------------
const events = [];
let seq = 0;
let offset = 0;
const clients = new Set();
let usage = { rows: [], at: 0, error: null };
let usageInFlight = null;
let loaded = false; // false while replaying the log on startup

function readNew() {
  let st;
  try { st = fs.statSync(EVENTS_FILE); } catch { return; }
  if (st.size < offset) { offset = 0; } // file truncated or rotated
  if (st.size === offset) return;
  const buf = Buffer.alloc(st.size - offset);
  const fd = fs.openSync(EVENTS_FILE, 'r');
  try { fs.readSync(fd, buf, 0, buf.length, offset); } finally { fs.closeSync(fd); }
  const lastNl = buf.lastIndexOf(0x0a);
  if (lastNl < 0) return; // line still incomplete
  offset += lastNl + 1;
  for (const line of buf.subarray(0, lastNl).toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    ev.seq = ++seq;
    events.push(ev);
    if (events.length > MAX_IN_MEMORY) events.shift();
    broadcast(ev);
    if (loaded && ev.source === 'delegate' && ev.type === 'end') refreshUsage();
  }
}

function broadcast(ev) {
  const data = `id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`;
  for (const res of clients) res.write(data);
}

readNew();
loaded = true;
setInterval(readNew, 300);
setInterval(() => { for (const res of clients) res.write(':\n\n'); }, 20000);

// ---- Antigravity limits (agy -p /usage) ------------------------------------------------------

function refreshUsage() {
  if (usageInFlight) return usageInFlight;
  usageInFlight = new Promise((done) => {
    let out = '';
    let ch;
    try {
      ch = spawn(AGY, ['-p', '/usage', '--print-timeout', '30s'], { cwd: ROOT, windowsHide: true });
    } catch (e) {
      usage = { ...usage, at: Date.now(), error: String(e) };
      usageInFlight = null;
      return done();
    }
    ch.stdout.on('data', (d) => { out += d; });
    ch.on('error', (e) => { usage = { ...usage, at: Date.now(), error: String(e) }; });
    ch.on('close', () => {
      const rows = out.split(/\r?\n/)
        .map((l) => l.split('\t'))
        .filter((c) => c.length >= 3 && /%/.test(c[2]))
        .map((c) => ({ group: c[0], item: c[1], remaining: parseFloat(c[2]), reset: c[3] || null }));
      usage = { rows, at: Date.now(), error: rows.length ? null : out.slice(0, 300) || 'no response' };
      usageInFlight = null;
      done();
    });
  });
  return usageInFlight;
}

// ---- Claude's last answer, read from the transcript ------------------------------------------
function lastAnswer(transcriptPath) {
  try {
    const st = fs.statSync(transcriptPath);
    const n = Math.min(st.size, 4_000_000);
    const b = Buffer.alloc(n);
    const fd = fs.openSync(transcriptPath, 'r');
    try { fs.readSync(fd, b, 0, n, st.size - n); } finally { fs.closeSync(fd); }
    const lines = b.toString('utf8').split('\n');
    const texts = [];
    for (let i = lines.length - 1; i >= 0; i--) {
      let o;
      try { o = JSON.parse(lines[i]); } catch { continue; }
      if (o.isSidechain) continue;
      const c = o.message?.content;
      if (o.type === 'user') {
        const onlyResults = Array.isArray(c) && c.length > 0 && c.every((x) => x.type === 'tool_result');
        if (!onlyResults) break;
        continue;
      }
      if (o.type === 'assistant' && Array.isArray(c)) {
        for (let j = c.length - 1; j >= 0; j--) if (c[j].type === 'text' && c[j].text) texts.unshift(c[j].text);
      }
    }
    return texts.join('\n\n');
  } catch { return ''; }
}

// ---- HTTP ------------------------------------------------------------------------------------
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.ttf': 'font/ttf', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon',
};

function readBody(req, limit = 8_000_000) {
  return new Promise((ok, ko) => {
    const chunks = [];
    let n = 0;
    req.on('data', (d) => { n += d.length; if (n > limit) { ko(new Error('too large')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', ko);
  });
}

function json(res, code, data) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
  // DNS rebinding defense: only answer requests targeting 127.0.0.1 or localhost by name.
  if (!ALLOWED_HOSTS.has(String(req.headers.host || '').toLowerCase())) { res.writeHead(403); res.end('host not allowed'); return; }
  // Writes come from hooks (no Origin) or from the local configuration page.
  if (!originAllowed(req.method, u.pathname, req.headers.origin, PORT)) { res.writeHead(403); res.end('origin not allowed'); return; }
  try {
    if (req.method === 'GET' && u.pathname === '/ping') { res.end('llm-reunion'); return; }

    if (req.method === 'POST' && u.pathname === '/claude') {
      const p = JSON.parse((await readBody(req)) || '{}');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
      const ev = fromHook(p);
      write(ev);
      if (ev.type === 'Stop' && !ev.last_message && p.transcript_path) {
        setTimeout(() => {
          const text = lastAnswer(p.transcript_path);
          if (text) write({ source: 'claude', type: 'Answer', session: ev.session, text });
        }, 500);
      } else if (ev.type === 'Stop' && ev.last_message) {
        write({ source: 'claude', type: 'Answer', session: ev.session, text: ev.last_message });
      }
      return;
    }

    // Running instance info: the panel detects restarts (started changes) and reloads from /history.
    if (req.method === 'GET' && u.pathname === '/info') {
      json(res, 200, { started: STARTED, seq, root: ROOT, dataDir: DATA_DIR, eventsFile: EVENTS_FILE });
      return;
    }

    if (req.method === 'GET' && u.pathname === '/history') {
      const after = Number(u.searchParams.get('after') || 0);
      const max = Math.min(Number(u.searchParams.get('max') || 20000), MAX_IN_MEMORY);
      const selected = events.filter((e) => e.seq > after);
      json(res, 200, selected.slice(-max));
      return;
    }

    if (req.method === 'GET' && u.pathname === '/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      const after = Number(req.headers['last-event-id'] || u.searchParams.get('after') || 0);
      for (const ev of events) if (ev.seq > after) res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    if (req.method === 'GET' && u.pathname === '/usage') {
      const stale = Date.now() - usage.at > 120_000;
      if (!usage.at) await refreshUsage();
      else if (stale) refreshUsage();
      json(res, 200, usage);
      return;
    }

    if (req.method === 'GET' && u.pathname === '/config') {
      json(res, 200, getConfigData(usage.rows));
      return;
    }

    if (req.method === 'PUT' && u.pathname === '/config') {
      let body;
      try {
        body = await readBody(req, MAX_CONFIG_BODY);
      } catch (e) {
        if (e.message === 'too large') {
          json(res, 413, { errors: ['request too large (maximum 200 KB)'] });
          return;
        }
        throw e;
      }
      let cfg;
      try {
        cfg = JSON.parse(body || 'null');
      } catch {
        json(res, 400, { errors: ['invalid JSON'] });
        return;
      }
      const result = saveConfig(cfg);
      if (!result.ok) {
        json(res, 400, { errors: result.errors });
        return;
      }
      json(res, 200, { ok: true });
      return;
    }

    // Active rules for a folder: thinker, executor, delegation mode, whether the folder is delegable.
    if (req.method === 'GET' && u.pathname === '/rules') {
      json(res, 200, rulesData(u.searchParams.get('folder') || '', usage.rows));
      return;
    }

    // Updates thinker, executor, and mode only: the panel toggles them with a click.
    if (req.method === 'PUT' && u.pathname === '/rules') {
      let change;
      try {
        change = JSON.parse((await readBody(req, 10_000)) || '{}');
      } catch {
        json(res, 400, { errors: ['invalid JSON'] });
        return;
      }
      const result = updateRules(change);
      if (!result.ok) {
        json(res, 400, { errors: result.errors });
        return;
      }
      write({ source: 'llm-reunion', type: 'rules', ...result.roles });
      json(res, 200, result);
      return;
    }

    if (req.method === 'GET' && u.pathname === '/config/choice') {
      const size = u.searchParams.get('size') || '';
      const mode = u.searchParams.get('mode') || undefined;
      try {
        const cfg = readConfig();
        const result = chooseEngine(cfg, { size, mode, quota: usage.rows, available: engineAvailable(cfg) });
        json(res, 200, result);
      } catch (e) {
        json(res, 400, { error: String(e.message || e) });
      }
      return;
    }

    if (req.method === 'GET') {
      const rel = decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname);
      const file = path.normalize(path.join(PUBLIC_DIR, rel));
      if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end('not found'); return;
      }
      res.writeHead(200, { 'content-type': MIME_TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      fs.createReadStream(file).pipe(res);
      return;
    }

    res.writeHead(405); res.end();
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: String(e.message || e) });
    else res.end();
    write({ source: 'llm-reunion', type: 'error', text: truncate(String(e.stack || e), 2000) });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.log(`[llm-reunion] port ${PORT} is already in use: LLM Reunion is already running.`); process.exit(0); }
  throw e;
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[llm-reunion] listening on http://127.0.0.1:${PORT}`);
  write({ source: 'llm-reunion', type: 'started', pid: process.pid });
});
