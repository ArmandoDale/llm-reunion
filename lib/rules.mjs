// Delegation rules read and changed on the fly: used by the panel, skill, and web page.
import { FAMILIES, DELEGATION_MODES, readConfig, readLocal, folderRule, rolesOf, validateConfig } from './config.mjs';
import { saveConfig } from './server-config.mjs';

const engineLabel = (cfg, id) => {
  const m = (cfg.engines || []).find((x) => x.id === id);
  if (!m) return id;
  const fam = FAMILIES[m.model]?.label || m.model;
  const prof = cfg.profiles?.[m.profile]?.label;
  return prof ? `${fam} (${prof})` : fam;
};

/**
 * Active rules, ready to display. Empty `folder`: no folder verdict.
 */
export function rulesData(folder, usageRows = []) {
  const cfg = readConfig();
  const roles = rolesOf(cfg);
  let verdict = null;
  let localError = null;
  if (folder) {
    try {
      const r = folderRule(folder, readLocal());
      verdict = { delegable: r.delegable, path: r.rule?.path || null, note: r.rule?.note || null };
    } catch (e) {
      localError = String(e.message || e);
      verdict = { delegable: false, path: null, note: 'local.json is unreadable' };
    }
  }
  const primary = Object.values(cfg.profiles || {}).find((p) => p.primary);
  return {
    ...roles,
    session: primary?.label || 'session',
    labels: {
      thinker: roles.thinker === 'session' ? 'this session' : engineLabel(cfg, roles.thinker),
      executor: roles.executor === 'auto' ? 'automatic' : engineLabel(cfg, roles.executor),
    },
    engines: (cfg.engines || []).map((m) => ({ id: m.id, label: engineLabel(cfg, m.id) })),
    modes: DELEGATION_MODES,
    order: cfg.policy?.order?.[cfg.mode] || {},
    policyMode: cfg.mode,
    folder: verdict,
    localError,
    quota: Array.isArray(usageRows) ? usageRows : [],
  };
}

/**
 * Updates thinker, executor, and mode in the configuration and saves it (with a backup copy).
 */
export function updateRules(change, save = saveConfig) {
  if (!change || typeof change !== 'object' || Array.isArray(change)) {
    return { ok: false, errors: ['invalid request body'] };
  }
  const cfg = readConfig();
  const roles = { ...rolesOf(cfg) };
  if (change.thinker !== undefined) roles.thinker = change.thinker;
  if (change.executor !== undefined) roles.executor = change.executor;
  if (change.mode !== undefined) roles.mode = change.mode;
  const next = {
    ...cfg,
    roles: { ...(cfg.roles || {}), thinker: roles.thinker, executor: roles.executor },
    delegation: { ...(cfg.delegation || {}), mode: roles.mode },
  };
  const errors = validateConfig(next);
  if (errors.length) return { ok: false, errors };
  const res = save(next);
  if (res && res.ok === false) return res;
  return { ok: true, roles };
}
