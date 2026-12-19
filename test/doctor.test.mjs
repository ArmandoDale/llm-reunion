import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG } from '../lib/config.mjs';
import {
  checkNode,
  checkDataDir,
  checkServer,
  checkAgy,
  checkEngines,
  checkProfiles,
  validateFile,
} from '../doctor.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCTOR = path.join(ROOT, 'doctor.mjs');

function getUnusedPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function runDoctor(args, { reunionHome, reunionPort }) {
  const env = { ...process.env, LLM_REUNION_HOME: reunionHome, LLM_REUNION_PORT: String(reunionPort) };
  delete env.LLM_REUNION_CONFIG;
  delete env.LLM_REUNION_LOCAL;
  try {
    const stdout = execFileSync(process.execPath, [DOCTOR, ...args], {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (e) {
    return {
      status: e.status ?? 1,
      stdout: String(e.stdout || ''),
      stderr: String(e.stderr || ''),
    };
  }
}

describe('doctor CLI (isolated LLM_REUNION_HOME and LLM_REUNION_PORT)', () => {
  it('treats a missing config as ok and an unreachable server as warn', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-reunion-doc-ok-'));
    const port = await getUnusedPort();
    try {
      const res = runDoctor(['--json'], { reunionHome: dir, reunionPort: port });
      assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stdout} ${res.stderr}`);
      const report = JSON.parse(res.stdout);
      assert.equal(report.ok, true);
      assert.deepEqual(
        report.checks.map((c) => c.id),
        ['node', 'data-dir', 'config', 'local', 'server', 'claude', 'agy', 'engines', 'profiles'],
      );

      const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
      assert.equal(byId.config.status, 'ok');
      assert.match(byId.config.message, /default config/i);
      assert.equal(byId.local.status, 'ok');
      assert.match(byId.local.message, /no excluded folders/i);
      assert.equal(byId.server.status, 'warn');
      assert.match(byId.server.fix, /server\.mjs/);
      assert.equal(byId['data-dir'].status, 'ok');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports fail and exit code 1 when config.json is broken JSON', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-reunion-doc-bad-json-'));
    const port = await getUnusedPort();
    fs.writeFileSync(path.join(dir, 'config.json'), '{ not valid json', 'utf8');
    try {
      const res = runDoctor(['--json'], { reunionHome: dir, reunionPort: port });
      assert.equal(res.status, 1);
      const report = JSON.parse(res.stdout);
      assert.equal(report.ok, false);
      const cfgCheck = report.checks.find((c) => c.id === 'config');
      assert.equal(cfgCheck.status, 'fail');
      assert.ok(cfgCheck.fix);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports fail and exit code 1 when config.json fails validateConfig', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-reunion-doc-bad-cfg-'));
    const port = await getUnusedPort();
    const broken = structuredClone(DEFAULT_CONFIG);
    broken.mode = 'invalid-mode';
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(broken), 'utf8');
    try {
      const res = runDoctor(['--json'], { reunionHome: dir, reunionPort: port });
      assert.equal(res.status, 1);
      const report = JSON.parse(res.stdout);
      assert.equal(report.ok, false);
      const cfgCheck = report.checks.find((c) => c.id === 'config');
      assert.equal(cfgCheck.status, 'fail');
      assert.match(cfgCheck.message, /invalid mode/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--validate returns exit 0 on valid config/local files (ignoring $schema) and exit 1 on invalid ones', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-reunion-doc-val-'));
    const port = await getUnusedPort();
    const validCfg = path.join(dir, 'valid-config.json');
    const invalidCfg = path.join(dir, 'invalid-config.json');
    const validLocal = path.join(dir, 'valid-local.json');
    const invalidLocal = path.join(dir, 'invalid-local.json');

    fs.writeFileSync(validCfg, JSON.stringify({ $schema: './config.schema.json', ...DEFAULT_CONFIG }), 'utf8');
    fs.writeFileSync(invalidCfg, JSON.stringify({ $schema: './config.schema.json', mode: 'nope' }), 'utf8');
    fs.writeFileSync(validLocal, JSON.stringify({
      $schema: './local.schema.json',
      folders: [{ path: dir, delegable: false, note: 'test' }],
    }), 'utf8');
    fs.writeFileSync(invalidLocal, JSON.stringify({
      $schema: './local.schema.json',
      folders: [{ path: '', delegable: 'yes' }],
    }), 'utf8');

    try {
      const r1 = runDoctor(['--validate', validCfg], { reunionHome: dir, reunionPort: port });
      assert.equal(r1.status, 0);
      assert.match(r1.stdout, /valid/);

      const r2 = runDoctor(['--validate', invalidCfg], { reunionHome: dir, reunionPort: port });
      assert.equal(r2.status, 1);
      assert.match(r2.stdout, /invalid mode/i);

      const r3 = runDoctor(['--validate', validLocal], { reunionHome: dir, reunionPort: port });
      assert.equal(r3.status, 0);
      assert.match(r3.stdout, /valid/);

      const r4 = runDoctor(['--validate', invalidLocal], { reunionHome: dir, reunionPort: port });
      assert.equal(r4.status, 1);
      assert.match(r4.stdout, /missing path/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('doctor exported check functions', () => {
  it('checkNode accepts Node 24+ and fails older versions', () => {
    assert.equal(checkNode('24.0.0').status, 'ok');
    assert.equal(checkNode('25.1.0').status, 'ok');
    const old = checkNode('22.12.0');
    assert.equal(old.status, 'fail');
    assert.ok(old.fix);
  });

  it('checkDataDir warns when folder does not exist and succeeds when writable', () => {
    const missing = path.join(os.tmpdir(), `llm-reunion-missing-dir-${Date.now()}-${Math.random()}`);
    const w = checkDataDir(missing);
    assert.equal(w.status, 'warn');
    assert.match(w.message, /first start/i);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-reunion-writable-'));
    try {
      assert.equal(checkDataDir(dir).status, 'ok');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('checkServer returns ok when /ping answers llm-reunion', async () => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/ping') res.end('llm-reunion');
      else { res.writeHead(404); res.end(); }
    });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const { port } = srv.address();
    try {
      const res = await checkServer({ port });
      assert.equal(res.status, 'ok');
    } finally {
      await new Promise((ok) => srv.close(ok));
    }
  });

  it('checkAgy warns when agy executable is missing and succeeds when no agy profile exists', () => {
    const warn = checkAgy(DEFAULT_CONFIG, { isInstalled: () => false });
    assert.equal(warn.status, 'warn');
    assert.match(warn.message, /Gemini engines will be skipped/);

    const claudeOnly = structuredClone(DEFAULT_CONFIG);
    delete claudeOnly.profiles.antigravity;
    assert.equal(checkAgy(claudeOnly, { isInstalled: () => false }).status, 'ok');
  });

  it('checkEngines fails when a task size has no available engine', () => {
    const res = checkEngines(DEFAULT_CONFIG, { quota: [], available: () => false });
    assert.equal(res.status, 'fail');
    assert.match(res.message, /small/);
    assert.match(res.message, /medium/);
    assert.match(res.message, /large/);
  });

  it('checkProfiles warns on missing claude-code configDir and gives CLAUDE_CONFIG_DIR fix', () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    const missingDir = path.join(os.tmpdir(), `llm-reunion-no-claude-dir-${Date.now()}`);
    cfg.profiles.second = { type: 'claude-code', label: 'Second', configDir: missingDir };
    const warn = checkProfiles(cfg);
    assert.equal(warn.status, 'warn');
    assert.match(warn.fix, /CLAUDE_CONFIG_DIR=/);
    assert.match(warn.fix, /\/login/);

    const existingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-reunion-claude-dir-'));
    try {
      cfg.profiles.second.configDir = existingDir;
      assert.equal(checkProfiles(cfg).status, 'ok');
    } finally {
      fs.rmSync(existingDir, { recursive: true, force: true });
    }
  });

  it('validateFile detects local vs config by content', () => {
    const presetRes = validateFile(path.join(ROOT, 'presets', 'claude-only.json'));
    assert.equal(presetRes.ok, true);
    assert.equal(presetRes.kind, 'config');
  });
});
