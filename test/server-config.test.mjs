import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../lib/config.mjs';
import { getConfigData, originAllowed, backupPath, saveConfig } from '../lib/server-config.mjs';

function clone(o = DEFAULT_CONFIG) {
  return structuredClone(o);
}

describe('originAllowed', () => {
  it('always allows GET even with any Origin', () => {
    assert.equal(originAllowed('GET', '/config', 'http://example.com', 47900), true);
    assert.equal(originAllowed('GET', '/ping', undefined, 47900), true);
  });

  it('allows PUT /config and PUT /rules with no Origin or local Origin on the same port', () => {
    assert.equal(originAllowed('PUT', '/config', undefined, 47900), true);
    assert.equal(originAllowed('PUT', '/config', '', 47900), true);
    assert.equal(originAllowed('PUT', '/config', 'http://127.0.0.1:47900', 47900), true);
    assert.equal(originAllowed('PUT', '/config', 'http://localhost:47900', 47900), true);
    assert.equal(originAllowed('PUT', '/rules', 'http://127.0.0.1:47900', 47900), true);
    assert.equal(originAllowed('PUT', '/rules', 'http://localhost:47900', 47900), true);
  });

  it('rejects PUT /config with external origins, wrong ports, https, or trailing slash', () => {
    assert.equal(originAllowed('PUT', '/config', 'http://evil.example', 47900), false);
    assert.equal(originAllowed('PUT', '/config', 'http://127.0.0.1:47901', 47900), false);
    assert.equal(originAllowed('PUT', '/config', 'http://localhost:3000', 47900), false);
    assert.equal(originAllowed('PUT', '/config', 'https://localhost:47900', 47900), false);
    assert.equal(originAllowed('PUT', '/config', 'http://localhost:47900/', 47900), false);
    assert.equal(originAllowed('PUT', '/config', 'null', 47900), false);
  });

  it('keeps POST /claude and other non-GET methods unchanged', () => {
    assert.equal(originAllowed('POST', '/claude', undefined, 47900), true);
    assert.equal(originAllowed('POST', '/claude', 'http://127.0.0.1:47900', 47900), false);
    assert.equal(originAllowed('POST', '/claude', 'http://localhost:47900', 47900), false);
    assert.equal(originAllowed('PUT', '/other', 'http://localhost:47900', 47900), false);
    assert.equal(originAllowed('DELETE', '/config', 'http://localhost:47900', 47900), false);
  });
});

describe('saveConfig', () => {
  it('saves a valid config, creates a backup of the previous one, and leaves no temp files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-reunion-save-'));
    try {
      const file = path.join(dir, 'config.json');
      const initial = clone();
      initial.mode = 'saver';
      fs.writeFileSync(file, JSON.stringify(initial, null, 2), 'utf8');

      const updated = clone();
      updated.mode = 'max';
      const res = saveConfig(updated, file);

      assert.deepEqual(res, { ok: true });
      const readBack = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(readBack.mode, 'max');

      const bakFile = backupPath(file);
      assert.equal(bakFile, path.join(dir, 'config.bak.json'));
      const bak = JSON.parse(fs.readFileSync(bakFile, 'utf8'));
      assert.equal(bak.mode, 'saver');

      const leftovers = fs.readdirSync(dir).filter((f) => f.includes('.tmp-'));
      assert.deepEqual(leftovers, []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates the directory and saves even when the initial file does not exist', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-reunion-new-'));
    try {
      const file = path.join(dir, 'sub', 'config.json');
      const res = saveConfig(clone(), file);
      assert.deepEqual(res, { ok: true });
      assert.equal(fs.existsSync(file), true);
      assert.equal(fs.existsSync(backupPath(file)), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects an invalid config without modifying the file or creating a backup', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-reunion-inv-'));
    try {
      const file = path.join(dir, 'config.json');
      const initial = clone();
      fs.writeFileSync(file, JSON.stringify(initial), 'utf8');

      const invalid = clone();
      invalid.mode = 'nonexistent';
      const res = saveConfig(invalid, file);

      assert.equal(res.ok, false);
      assert.ok(Array.isArray(res.errors) && res.errors.length > 0);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), initial);
      assert.equal(fs.existsSync(backupPath(file)), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('getConfigData', () => {
  it('returns serializable families without functions and distinct quotaGroups', () => {
    const rows = [
      { group: 'Gemini Models', item: '5h', remaining: 80 },
      { group: 'Gemini Models', item: 'Weekly', remaining: 90 },
      { group: 'Claude and GPT models', item: '5h', remaining: 50 },
    ];
    const data = getConfigData(rows);

    assert.ok(data.config && typeof data.config === 'object');
    assert.ok(typeof data.path === 'string' && data.path.length > 0);
    assert.deepEqual(data.quotaGroups, ['Gemini Models', 'Claude and GPT models']);
    assert.ok(Array.isArray(data.families) && data.families.length > 0);
    for (const f of data.families) {
      assert.deepEqual(Object.keys(f).sort(), ['effort', 'engine', 'key', 'label']);
      for (const val of Object.values(f)) {
        assert.notEqual(typeof val, 'function');
      }
    }
  });
});
