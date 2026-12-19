import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONFIG,
  FAMILIES,
  PROFILE_TYPES,
  VALID_MODES,
  VALID_SIZES,
  DELEGATION_MODES,
  validateConfig,
  chooseEngine,
} from '../lib/config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRESETS_DIR = path.join(ROOT, 'presets');

const EXPECTED_PRESETS = [
  'claude-only.json',
  'claude-and-gemini.json',
  'two-claude-accounts.json',
  'saver.json',
];

function loadJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function collectPropertyNodes(schema, pathPrefix = '') {
  const results = [];
  if (!schema || typeof schema !== 'object') return results;
  if (schema.properties && typeof schema.properties === 'object') {
    for (const [key, prop] of Object.entries(schema.properties)) {
      const fullKey = pathPrefix ? `${pathPrefix}.${key}` : key;
      results.push({ key: fullKey, node: prop });
      results.push(...collectPropertyNodes(prop, fullKey));
    }
  }
  if (schema.items && typeof schema.items === 'object') {
    results.push(...collectPropertyNodes(schema.items, `${pathPrefix}[]`));
  }
  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    results.push(...collectPropertyNodes(schema.additionalProperties, `${pathPrefix}.*`));
  }
  if (schema.$defs && typeof schema.$defs === 'object') {
    for (const [defName, defSchema] of Object.entries(schema.$defs)) {
      results.push(...collectPropertyNodes(defSchema, `$defs.${defName}`));
    }
  }
  return results;
}

describe('presets', () => {
  const files = fs.readdirSync(PRESETS_DIR).filter((f) => f.endsWith('.json')).sort();

  it('includes all expected preset files', () => {
    assert.deepEqual(files, [...EXPECTED_PRESETS].sort());
  });

  for (const name of EXPECTED_PRESETS) {
    it(`${name} parses, passes validateConfig, and chooses an engine for every size`, () => {
      const preset = loadJson(path.join(PRESETS_DIR, name));
      assert.equal(preset.$schema, '../config.schema.json');
      assert.deepEqual(validateConfig(preset), []);

      for (const size of VALID_SIZES) {
        const res = chooseEngine(preset, { size, quota: [] });
        assert.ok(res.engine, `${name} should pick an engine for size=${size}`);
      }

      // Even without agy installed, every preset falls back to a Claude engine.
      const claudeOnlyAvailable = (e) => preset.profiles[e.profile]?.type !== 'agy';
      for (const size of VALID_SIZES) {
        const res = chooseEngine(preset, { size, quota: [], available: claudeOnlyAvailable });
        assert.ok(res.engine, `${name} should fall back to a Claude engine for size=${size}`);
      }
    });
  }

  it('claude-and-gemini.json equals DEFAULT_CONFIG apart from $schema', () => {
    const preset = loadJson(path.join(PRESETS_DIR, 'claude-and-gemini.json'));
    const { $schema, ...rest } = preset;
    assert.equal($schema, '../config.schema.json');
    assert.deepEqual(rest, DEFAULT_CONFIG);
  });

  it('claude-only.json uses only claude-code with sonnet-claude and haiku-claude', () => {
    const preset = loadJson(path.join(PRESETS_DIR, 'claude-only.json'));
    assert.deepEqual(Object.keys(preset.profiles), ['main']);
    assert.equal(preset.profiles.main.type, 'claude-code');
    const ids = preset.engines.map((e) => e.id).sort();
    assert.deepEqual(ids, ['haiku-claude', 'sonnet-claude']);
    const haiku = preset.engines.find((e) => e.id === 'haiku-claude');
    assert.equal(haiku.model, 'claude-haiku');
    assert.equal(haiku.cost, 1);
    assert.equal(haiku.quality, 2);
  });

  it('two-claude-accounts.json adds second profile and sonnet-second as last fallback', () => {
    const preset = loadJson(path.join(PRESETS_DIR, 'two-claude-accounts.json'));
    assert.equal(preset.profiles.second.type, 'claude-code');
    assert.equal(preset.profiles.second.configDir, '~/.claude-second');
    assert.ok(preset.profiles.antigravity);
    const secondEngine = preset.engines.find((e) => e.id === 'sonnet-second');
    assert.ok(secondEngine);
    assert.equal(secondEngine.profile, 'second');
    assert.equal(secondEngine.model, 'claude-sonnet');
    for (const mode of VALID_MODES) {
      for (const size of VALID_SIZES) {
        const order = preset.policy.order[mode][size];
        assert.equal(order.at(-1), 'sonnet-second', `order.${mode}.${size} should end with sonnet-second`);
      }
    }
  });

  it('saver.json sets saver mode, quotaThreshold 20, and automatic delegation', () => {
    const preset = loadJson(path.join(PRESETS_DIR, 'saver.json'));
    assert.equal(preset.mode, 'saver');
    assert.equal(preset.policy.quotaThreshold, 20);
    assert.equal(preset.delegation.mode, 'automatic');
  });
});

describe('JSON schemas', () => {
  it('config.schema.json describes every top-level key of DEFAULT_CONFIG and all nested properties', () => {
    const schema = loadJson(path.join(ROOT, 'config.schema.json'));
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema.properties.$schema.type, 'string');

    for (const key of Object.keys(DEFAULT_CONFIG)) {
      assert.ok(schema.properties[key], `config.schema.json is missing top-level property "${key}"`);
      assert.equal(typeof schema.properties[key].description, 'string', `property "${key}" must have a description`);
      assert.ok(schema.properties[key].description.trim().length > 0, `property "${key}" description must be non-empty`);
    }

    for (const { key, node } of collectPropertyNodes(schema)) {
      assert.equal(typeof node.description, 'string', `schema property "${key}" must have a description`);
      assert.ok(node.description.trim().length > 0, `schema property "${key}" description must be non-empty`);
    }

    assert.deepEqual(schema.properties.mode.enum, VALID_MODES);
    assert.deepEqual(schema.properties.delegation.properties.mode.enum, DELEGATION_MODES);
    assert.deepEqual(schema.$defs.profile.properties.type.enum, Object.keys(PROFILE_TYPES));
    assert.deepEqual(schema.$defs.engine.properties.model.enum, Object.keys(FAMILIES));
    assert.deepEqual(schema.$defs.sizeOrder.propertyNames.enum, VALID_SIZES);
  });

  it('local.schema.json describes folders and allows $schema', () => {
    const schema = loadJson(path.join(ROOT, 'local.schema.json'));
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema.properties.$schema.type, 'string');
    assert.deepEqual(schema.required, ['folders']);

    for (const { key, node } of collectPropertyNodes(schema)) {
      assert.equal(typeof node.description, 'string', `local schema property "${key}" must have a description`);
      assert.ok(node.description.trim().length > 0, `local schema property "${key}" description must be non-empty`);
    }
  });
});
