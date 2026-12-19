// LLM Reunion configuration: loading, validation, and automatic engine selection.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, AGY, installed } from './events.mjs';

export const FAMILIES = {
  hydrogen: { engine: 'agy', label: 'Hydrogen', id: (e) => `gemini-4-hydrogen-${e}`, effort: ['low', 'medium', 'high', 'xhigh'], base: 'medium' },
  neon: { engine: 'agy', label: 'Neon', id: (e) => `gemini-4-neon-${e}`, effort: ['low', 'medium', 'high', 'xhigh'], base: 'medium' },
  carbon: { engine: 'agy', label: 'Carbon', id: (e) => `gemini-4-carbon-${e}`, effort: ['low', 'medium', 'high'], base: 'medium' },
  orchestrator: { engine: 'agy', label: 'Orchestrator', id: () => 'gemini-pro-orchestrator-neon', effort: [], base: null },
  opus: { engine: 'agy', label: 'Opus', id: (e) => `claude-opus-5-5-${e}`, effort: ['low', 'medium', 'high'], base: 'medium' },
  sonnet: { engine: 'agy', label: 'Sonnet', id: (e) => `claude-sonnet-5-5-${e}`, effort: ['low', 'medium', 'high'], base: 'medium' },
  'claude-sonnet': { engine: 'claude', label: 'Claude Sonnet', id: () => 'sonnet', effort: [], base: null },
  'claude-opus': { engine: 'claude', label: 'Claude Opus', id: () => 'opus', effort: [], base: null },
  'claude-haiku': { engine: 'claude', label: 'Claude Haiku', id: () => 'haiku', effort: [], base: null },
};

// Supported profile types.
// Extension point: add 'compatible' here for OpenRouter and local LLMs.
export const PROFILE_TYPES = {
  'claude-code': { familyEngine: 'claude' },
  agy: { familyEngine: 'agy' },
};

export const VALID_MODES = ['saver', 'balanced', 'max'];
export const VALID_SIZES = ['small', 'medium', 'large'];
/** When Claude delegates: automatically, asking first, or only on request. */
export const DELEGATION_MODES = ['automatic', 'ask-first', 'on-request'];
/** "session" means the current session tool (Claude Code here): default for the thinker role. */
export const THINKER_SESSION = 'session';
/** "auto" means the engine is chosen from policy.order based on task size and quotas. */
export const EXECUTOR_AUTO = 'auto';

export const DEFAULT_CONFIG = {
  version: 1,
  mode: 'balanced',
  profiles: {
    main: { type: 'claude-code', label: 'Claude', configDir: null, primary: true },
    antigravity: { type: 'agy', label: 'Antigravity', executable: null },
  },
  engines: [
    { id: 'hydrogen', profile: 'antigravity', model: 'hydrogen', cost: 1, quality: 2, quota: 'Gemini Models' },
    { id: 'neon', profile: 'antigravity', model: 'neon', cost: 2, quality: 4, quota: 'Gemini Models' },
    { id: 'sonnet-agy', profile: 'antigravity', model: 'sonnet', cost: 2, quality: 3, quota: 'Claude and GPT models' },
    { id: 'sonnet-claude', profile: 'main', model: 'claude-sonnet', cost: 3, quality: 4, quota: null },
  ],
  roles: { thinker: THINKER_SESSION, executor: EXECUTOR_AUTO },
  delegation: { mode: 'automatic' },
  policy: {
    quotaThreshold: 10,
    effort: { saver: 'low', balanced: 'medium', max: 'high' },
    order: {
      saver: { small: ['hydrogen', 'sonnet-agy', 'sonnet-claude'], medium: ['hydrogen', 'neon', 'sonnet-agy', 'sonnet-claude'], large: ['neon', 'sonnet-agy', 'sonnet-claude'] },
      balanced: { small: ['hydrogen', 'neon', 'sonnet-claude'], medium: ['neon', 'sonnet-agy', 'sonnet-claude'], large: ['neon', 'sonnet-claude', 'sonnet-agy'] },
      max: { small: ['neon', 'sonnet-claude', 'hydrogen'], medium: ['neon', 'sonnet-claude', 'sonnet-agy'], large: ['neon', 'sonnet-claude', 'sonnet-agy'] },
    },
    review: 'primary',
  },
};

/**
 * Returns the path to the config file (LLM_REUNION_CONFIG or config.json in the data folder).
 */
export function configPath() {
  return process.env.LLM_REUNION_CONFIG
    ? path.resolve(process.env.LLM_REUNION_CONFIG)
    : path.join(DATA_DIR, 'config.json');
}

/**
 * Reads the configuration from the JSON file; returns defaults if the file is missing.
 */
export function readConfig() {
  const file = configPath();
  if (!fs.existsSync(file)) return structuredClone(DEFAULT_CONFIG);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Validates the configuration and returns an array of error messages (empty if valid).
 */
export function validateConfig(cfg) {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    return ['configuration is missing or invalid'];
  }

  const errors = [];

  if (!VALID_MODES.includes(cfg.mode)) {
    errors.push(`invalid mode: "${cfg.mode}" (allowed values: ${VALID_MODES.join(', ')})`);
  }

  const profiles = cfg.profiles;
  if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles)) {
    errors.push('profiles is missing or invalid');
  } else {
    const primaries = [];
    for (const [name, p] of Object.entries(profiles)) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        errors.push(`profile "${name}": invalid structure`);
        continue;
      }
      if (!Object.hasOwn(PROFILE_TYPES, p.type)) {
        errors.push(`profile "${name}": unknown type "${p.type}" (allowed types: ${Object.keys(PROFILE_TYPES).join(', ')})`);
      }
      if (p.primary === true) primaries.push(name);
    }
    if (primaries.length === 0) {
      errors.push('there must be one primary profile (primary: true)');
    } else if (primaries.length > 1) {
      errors.push(`only one primary profile is allowed (found: ${primaries.join(', ')})`);
    }
  }

  const engineIds = new Set();
  if (!Array.isArray(cfg.engines)) {
    errors.push('engines must be an array');
  } else {
    for (const m of cfg.engines) {
      if (!m || typeof m !== 'object' || Array.isArray(m)) {
        errors.push('invalid engine in engines list');
        continue;
      }
      if (!m.id || typeof m.id !== 'string') {
        errors.push('engine missing a valid id');
        continue;
      }
      if (engineIds.has(m.id)) {
        errors.push(`duplicate engine: "${m.id}"`);
      }
      engineIds.add(m.id);

      const profile = profiles && typeof profiles === 'object' && !Array.isArray(profiles) && Object.hasOwn(profiles, m.profile)
        ? profiles[m.profile]
        : null;
      if (!profile) {
        errors.push(`engine "${m.id}": profile "${m.profile}" does not exist`);
      }

      const family = Object.hasOwn(FAMILIES, m.model) ? FAMILIES[m.model] : null;
      if (!family) {
        errors.push(`engine "${m.id}": unknown model "${m.model}"`);
      }

      if (profile && family && Object.hasOwn(PROFILE_TYPES, profile.type)) {
        const expectedEngine = PROFILE_TYPES[profile.type].familyEngine;
        if (family.engine !== expectedEngine) {
          errors.push(`engine "${m.id}": model "${m.model}" (${family.engine}) is incompatible with profile "${m.profile}" (${profile.type})`);
        }
      }
    }
  }

  // roles and delegation are optional: defaults apply when omitted.
  if (cfg.roles !== undefined) {
    if (!cfg.roles || typeof cfg.roles !== 'object' || Array.isArray(cfg.roles)) {
      errors.push('roles is invalid');
    } else {
      const { thinker, executor } = cfg.roles;
      if (thinker !== undefined && thinker !== THINKER_SESSION && !engineIds.has(thinker)) {
        errors.push(`roles.thinker: "${thinker}" is neither "${THINKER_SESSION}" nor a defined engine`);
      }
      if (executor !== undefined && executor !== EXECUTOR_AUTO && !engineIds.has(executor)) {
        errors.push(`roles.executor: "${executor}" is neither "${EXECUTOR_AUTO}" nor a defined engine`);
      }
    }
  }
  if (cfg.delegation !== undefined) {
    if (!cfg.delegation || typeof cfg.delegation !== 'object' || Array.isArray(cfg.delegation)) {
      errors.push('delegation is invalid');
    } else if (cfg.delegation.mode !== undefined && !DELEGATION_MODES.includes(cfg.delegation.mode)) {
      errors.push(`invalid delegation.mode: "${cfg.delegation.mode}" (allowed values: ${DELEGATION_MODES.join(', ')})`);
    }
  }

  const policy = cfg.policy;
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
    errors.push('policy is missing or invalid');
  } else {
    const threshold = policy.quotaThreshold;
    if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
      errors.push(`invalid policy.quotaThreshold: ${threshold} (must be between 0 and 100)`);
    }

    if (!policy.order || typeof policy.order !== 'object' || Array.isArray(policy.order)) {
      errors.push('policy.order is missing or invalid');
    } else {
      for (const [mod, sizes] of Object.entries(policy.order)) {
        if (!VALID_MODES.includes(mod)) {
          errors.push(`policy.order: unknown mode "${mod}"`);
        }
        if (!sizes || typeof sizes !== 'object' || Array.isArray(sizes)) {
          errors.push(`policy.order.${mod}: invalid sizes object`);
          continue;
        }
        for (const [size, list] of Object.entries(sizes)) {
          if (!Array.isArray(list)) {
            errors.push(`policy.order.${mod}.${size}: must be an array of engines`);
            continue;
          }
          for (const engineId of list) {
            if (!engineIds.has(engineId)) {
              errors.push(`policy.order.${mod}.${size}: engine "${engineId}" does not exist`);
            }
          }
        }
      }
    }
  }

  return errors;
}

/**
 * Pure function that picks the first available engine according to policy.order[mode][size].
 */
export function chooseEngine(cfg, { size, mode, quota, available = () => true } = {}) {
  const mod = mode || cfg?.mode;
  const list = cfg?.policy?.order?.[mod]?.[size];
  if (!Array.isArray(list)) {
    throw new Error(`policy.order is not defined for mode="${mod}" and size="${size}"`);
  }

  const threshold = cfg.policy?.quotaThreshold ?? 0;
  const effort = cfg.policy?.effort?.[mod] ?? null;
  const enginesById = new Map((cfg.engines || []).map((m) => [m.id, m]));
  const quotaRows = Array.isArray(quota) ? quota : null;
  const skipped = [];

  for (const id of list) {
    const engine = enginesById.get(id);
    if (!engine) {
      skipped.push({ id, reason: 'engine not defined in config' });
      continue;
    }
    if (!available(engine)) {
      skipped.push({ id, reason: 'its client is not installed' });
      continue;
    }

    if (engine.quota === null || engine.quota === undefined) {
      return {
        engine,
        effort,
        reason: 'quota not tracked (always available)',
        skipped,
      };
    }

    if (!quotaRows || quotaRows.length === 0) {
      return {
        engine,
        effort,
        reason: 'quota unavailable, assuming engine is available',
        skipped,
      };
    }

    const groupRows = quotaRows.filter(
      (r) => r && r.group === engine.quota && typeof r.remaining === 'number' && Number.isFinite(r.remaining),
    );
    if (groupRows.length === 0) {
      return {
        engine,
        effort,
        reason: `quota "${engine.quota}" not present in /usage, assuming engine is available`,
        skipped,
      };
    }

    const minRemaining = Math.min(...groupRows.map((r) => r.remaining));
    if (minRemaining >= threshold) {
      return {
        engine,
        effort,
        reason: `quota "${engine.quota}" at ${minRemaining}% (>= ${threshold}%)`,
        skipped,
      };
    }

    skipped.push({
      id: engine.id,
      reason: `quota "${engine.quota}" at ${minRemaining}% (< ${threshold}%)`,
    });
  }

  return {
    engine: null,
    effort: null,
    reason: 'all quotas below threshold: primary session handles it',
    skipped,
  };
}

/**
 * Active roles with defaults: thinker, executor, and delegation mode.
 */
export function rolesOf(cfg) {
  return {
    thinker: cfg?.roles?.thinker || THINKER_SESSION,
    executor: cfg?.roles?.executor || EXECUTOR_AUTO,
    mode: cfg?.delegation?.mode || 'automatic',
  };
}

// ---- Folders excluded from delegation --------------------------------------------------------
// Stored in local.json inside the data folder (~/.llm-reunion), outside the plugin.
// Shape: { "folders": [ { "path": "C:\\...", "delegable": false, "note": "..." } ] }
// The most specific folder rule containing the target folder wins.

export function localPath() {
  return process.env.LLM_REUNION_LOCAL
    ? path.resolve(process.env.LLM_REUNION_LOCAL)
    : path.join(DATA_DIR, 'local.json');
}

export function readLocal() {
  const file = localPath();
  if (!fs.existsSync(file)) return { folders: [] };
  const l = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { ...l, folders: Array.isArray(l?.folders) ? l.folders : [] };
}

export function validateLocal(l) {
  const errors = [];
  if (!l || typeof l !== 'object' || !Array.isArray(l.folders)) return ['folders must be an array'];
  l.folders.forEach((f, i) => {
    if (!f || typeof f.path !== 'string' || !f.path.trim()) errors.push(`folders[${i}]: missing path`);
    if (f && f.delegable !== undefined && typeof f.delegable !== 'boolean') {
      errors.push(`folders[${i}]: delegable must be true or false`);
    }
  });
  return errors;
}

const normalize = (p) => path.resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/**
 * Pure function: checks whether a folder can be delegated. A rule without "delegable" excludes it.
 */
export function folderRule(folder, local) {
  const f = normalize(folder);
  let best = null;
  let length = -1;
  for (const r of local?.folders ?? []) {
    if (!r || typeof r.path !== 'string') continue;
    const base = normalize(r.path);
    if ((f === base || f.startsWith(base + '/')) && base.length > length) {
      best = r;
      length = base.length;
    }
  }
  return { delegable: best ? best.delegable === true : true, rule: best };
}

/**
 * Which engines can run here: an Antigravity engine needs its client (agy) installed.
 * Claude engines are always available, since LLM Reunion runs inside Claude Code.
 */
export function engineAvailable(cfg) {
  const cache = new Map();
  return (engine) => {
    const profile = cfg?.profiles?.[engine.profile];
    if (profile?.type !== 'agy') return true;
    const command = profile.executable || AGY;
    if (!cache.has(command)) cache.set(command, installed(command));
    return cache.get(command);
  };
}
