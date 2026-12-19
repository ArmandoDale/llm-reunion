import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, folderRule, rolesOf, validateConfig, validateLocal } from '../lib/config.mjs';
import { updateRules } from '../lib/rules.mjs';

const LOCAL = {
  folders: [
    { path: 'C:\\Excluded' },
    { path: 'C:\\Excluded\\allowed', delegable: true },
  ],
};

describe('folderRule', () => {
  it('excludes a listed folder and its subfolders', () => {
    assert.equal(folderRule('C:\\Excluded', LOCAL).delegable, false);
    assert.equal(folderRule('C:/excluded/project/src', LOCAL).delegable, false);
  });
  it('the most specific rule wins', () => {
    const r = folderRule('C:\\Excluded\\allowed\\x', LOCAL);
    assert.equal(r.delegable, true);
    assert.equal(r.rule.path, 'C:\\Excluded\\allowed');
  });
  it('does not confuse a name with the same prefix', () => {
    assert.equal(folderRule('C:\\Excluded2', LOCAL).delegable, true);
  });
  it('everything is delegable when there are no rules', () => {
    assert.equal(folderRule('C:\\Other', { folders: [] }).delegable, true);
  });
  it('validateLocal reports missing paths and non-boolean delegable', () => {
    assert.deepEqual(validateLocal(LOCAL), []);
    assert.equal(validateLocal({ folders: [{ delegable: 'no' }] }).length, 2);
  });
});

describe('roles and mode', () => {
  it('defaults: session thinks, auto executes, automatic delegation', () => {
    assert.deepEqual(rolesOf({}), { thinker: 'session', executor: 'auto', mode: 'automatic' });
    assert.deepEqual(validateConfig(DEFAULT_CONFIG), []);
  });
  it('rejects a non-existent engine and an unknown mode', () => {
    const cfg = { ...DEFAULT_CONFIG, roles: { thinker: 'ghost', executor: 'auto' }, delegation: { mode: 'wat' } };
    const errors = validateConfig(cfg);
    assert.ok(errors.some((e) => e.includes('ghost')));
    assert.ok(errors.some((e) => e.includes('wat')));
  });
  it('updateRules saves only valid values', () => {
    let saved = null;
    const save = (c) => { saved = c; return { ok: true }; };
    assert.equal(updateRules({ executor: 'ghost' }, save).ok, false);
    assert.equal(saved, null);
    const res = updateRules({ executor: 'neon', mode: 'ask-first' }, save);
    assert.equal(res.ok, true);
    assert.equal(saved.roles.executor, 'neon');
    assert.equal(saved.delegation.mode, 'ask-first');
  });
});
