import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG, readConfig, chooseEngine, validateConfig } from '../lib/config.mjs';

function clone(o = DEFAULT_CONFIG) {
  return structuredClone(o);
}

describe('readConfig', () => {
  it('default config is valid and generic', () => {
    assert.equal(DEFAULT_CONFIG.version, 1);
    assert.deepEqual(validateConfig(DEFAULT_CONFIG), []);
    // No personal paths in defaults: a fresh install starts clean.
    assert.doesNotMatch(JSON.stringify(DEFAULT_CONFIG), /[A-Za-z]:\\\\|\/Users\/|\/home\//);
  });
  it('uses default values when the configured file does not exist', () => {
    const prev = process.env.LLM_REUNION_CONFIG;
    process.env.LLM_REUNION_CONFIG = path.join(os.tmpdir(), `llm-reunion-missing-${Date.now()}.json`);
    try {
      const cfg = readConfig();
      assert.deepEqual(cfg, DEFAULT_CONFIG);
    } finally {
      if (prev === undefined) delete process.env.LLM_REUNION_CONFIG;
      else process.env.LLM_REUNION_CONFIG = prev;
    }
  });

  it('reads from LLM_REUNION_CONFIG when the file exists', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-reunion-cfg-'));
    const file = path.join(dir, 'custom.json');
    const custom = clone();
    custom.mode = 'saver';
    fs.writeFileSync(file, JSON.stringify(custom), 'utf8');

    const prev = process.env.LLM_REUNION_CONFIG;
    process.env.LLM_REUNION_CONFIG = file;
    try {
      const cfg = readConfig();
      assert.equal(cfg.mode, 'saver');
    } finally {
      if (prev === undefined) delete process.env.LLM_REUNION_CONFIG;
      else process.env.LLM_REUNION_CONFIG = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('validateConfig', () => {
  it('accepts the default config without errors', () => {
    assert.deepEqual(validateConfig(clone()), []);
  });

  it('rejects an unknown profile type', () => {
    const cfg = clone();
    cfg.profiles.openrouter = { type: 'compatible', label: 'OpenRouter' };
    const errors = validateConfig(cfg);
    assert.ok(errors.some((e) => /unknown type/i.test(e) && e.includes('compatible')));
  });

  it('rejects an engine referencing a non-existent profile', () => {
    const cfg = clone();
    cfg.engines.push({ id: 'extra', profile: 'ghost', model: 'hydrogen', cost: 1, quality: 1, quota: null });
    const errors = validateConfig(cfg);
    assert.ok(errors.some((e) => e.includes('ghost') && /does not exist/i.test(e)));
  });

  it('rejects an unknown model not present in FAMILIES', () => {
    const cfg = clone();
    cfg.engines[0].model = 'made-up-model';
    const errors = validateConfig(cfg);
    assert.ok(errors.some((e) => e.includes('made-up-model') && /unknown model/i.test(e)));
  });

  it('rejects models incompatible with the profile type', () => {
    const cfg = clone();
    cfg.engines[0].profile = 'main'; // hydrogen (agy) on claude-code profile
    cfg.engines[3].profile = 'antigravity'; // claude-sonnet (claude) on agy profile
    const errors = validateConfig(cfg);
    assert.ok(errors.some((e) => e.includes('hydrogen') && /incompatible/i.test(e)));
    assert.ok(errors.some((e) => e.includes('sonnet-claude') && /incompatible/i.test(e)));
  });

  it('rejects non-existent engines in policy.order', () => {
    const cfg = clone();
    cfg.policy.order.balanced.small.push('missing-engine');
    const errors = validateConfig(cfg);
    assert.ok(errors.some((e) => e.includes('missing-engine') && /does not exist/i.test(e)));
  });

  it('rejects an invalid mode', () => {
    const cfg = clone();
    cfg.mode = 'turbo';
    const errors = validateConfig(cfg);
    assert.ok(errors.some((e) => /invalid mode/i.test(e)));
  });

  it('rejects quotaThreshold outside 0..100', () => {
    const cfgLow = clone();
    cfgLow.policy.quotaThreshold = -1;
    assert.ok(validateConfig(cfgLow).some((e) => /quotaThreshold/i.test(e)));

    const cfgHigh = clone();
    cfgHigh.policy.quotaThreshold = 101;
    assert.ok(validateConfig(cfgHigh).some((e) => /quotaThreshold/i.test(e)));
  });

  it('requires exactly one primary profile', () => {
    const cfgNone = clone();
    delete cfgNone.profiles.main.primary;
    assert.ok(validateConfig(cfgNone).some((e) => /primary/i.test(e)));

    const cfgTwo = clone();
    cfgTwo.profiles.second = { type: 'claude-code', label: 'Second', configDir: null, primary: true };
    assert.ok(validateConfig(cfgTwo).some((e) => /only one primary profile/i.test(e)));
  });
});

describe('chooseEngine', () => {
  const highQuota = [
    { group: 'Gemini Models', item: '5h', remaining: 80, reset: null },
    { group: 'Gemini Models', item: 'Weekly', remaining: 90, reset: null },
    { group: 'Claude and GPT models', item: '5h', remaining: 70, reset: null },
    { group: 'Claude and GPT models', item: 'Weekly', remaining: 60, reset: null },
  ];

  it('picks the first available engine in order', () => {
    const res = chooseEngine(DEFAULT_CONFIG, { size: 'medium', mode: 'balanced', quota: highQuota });
    assert.equal(res.engine.id, 'neon');
    assert.equal(res.effort, 'medium');
    assert.deepEqual(res.skipped, []);
    assert.match(res.reason, /80%/);
  });

  it('skips engines below quota threshold using the minimum between 5h and weekly', () => {
    const quota = [
      { group: 'Gemini Models', item: '5h', remaining: 85, reset: null },
      { group: 'Gemini Models', item: 'Weekly', remaining: 5, reset: null }, // min = 5 < 10
      { group: 'Claude and GPT models', item: '5h', remaining: 10, reset: null }, // right at threshold (>= 10)
      { group: 'Claude and GPT models', item: 'Weekly', remaining: 40, reset: null },
    ];
    const res = chooseEngine(DEFAULT_CONFIG, { size: 'medium', mode: 'balanced', quota });
    assert.equal(res.engine.id, 'sonnet-agy');
    assert.deepEqual(res.skipped.map((s) => s.id), ['neon']);
    assert.match(res.skipped[0].reason, /5%/);
  });

  it('picks an engine with null quota when others are below threshold', () => {
    const lowQuota = [
      { group: 'Gemini Models', item: '5h', remaining: 2, reset: null },
      { group: 'Gemini Models', item: 'Weekly', remaining: 50, reset: null },
      { group: 'Claude and GPT models', item: '5h', remaining: 9, reset: null },
      { group: 'Claude and GPT models', item: 'Weekly', remaining: 9, reset: null },
    ];
    const res = chooseEngine(DEFAULT_CONFIG, { size: 'medium', mode: 'balanced', quota: lowQuota });
    assert.equal(res.engine.id, 'sonnet-claude');
    assert.deepEqual(res.skipped.map((s) => s.id), ['neon', 'sonnet-agy']);
    assert.match(res.reason, /not tracked|available/i);
  });

  it('assumes all engines are available when quota is unknown', () => {
    const resNull = chooseEngine(DEFAULT_CONFIG, { size: 'small', mode: 'balanced', quota: null });
    assert.equal(resNull.engine.id, 'hydrogen');
    assert.deepEqual(resNull.skipped, []);

    const resEmpty = chooseEngine(DEFAULT_CONFIG, { size: 'small', mode: 'balanced', quota: [] });
    assert.equal(resEmpty.engine.id, 'hydrogen');
  });

  it('returns null engine when all quotas are exhausted', () => {
    const cfg = clone();
    cfg.policy.order.balanced.small = ['hydrogen', 'neon', 'sonnet-agy'];
    const exhaustedQuota = [
      { group: 'Gemini Models', item: '5h', remaining: 0, reset: null },
      { group: 'Claude and GPT models', item: '5h', remaining: 4, reset: null },
    ];
    const res = chooseEngine(cfg, { size: 'small', mode: 'balanced', quota: exhaustedQuota });
    assert.equal(res.engine, null);
    assert.equal(res.reason, 'all quotas below threshold: primary session handles it');
    assert.equal(res.skipped.length, 3);
  });

  it('different modes yield different orders and mode efforts', () => {
    const saver = chooseEngine(DEFAULT_CONFIG, { size: 'small', mode: 'saver', quota: highQuota });
    const balanced = chooseEngine(DEFAULT_CONFIG, { size: 'small', mode: 'balanced', quota: highQuota });
    const max = chooseEngine(DEFAULT_CONFIG, { size: 'small', mode: 'max', quota: highQuota });

    assert.equal(saver.engine.id, 'hydrogen');
    assert.equal(saver.effort, 'low');

    assert.equal(balanced.engine.id, 'hydrogen');
    assert.equal(balanced.effort, 'medium');

    assert.equal(max.engine.id, 'neon');
    assert.equal(max.effort, 'high');
  });

  it('skips engines whose client is not installed', () => {
    const cfg = clone();
    const available = (engine) => cfg.profiles[engine.profile].type !== 'agy';
    const res = chooseEngine(cfg, { size: 'small', mode: 'balanced', quota: [], available });
    assert.equal(res.engine.id, 'sonnet-claude');
    assert.ok(res.skipped.some((x) => x.id === 'hydrogen' && /not installed/.test(x.reason)));
  });
});
