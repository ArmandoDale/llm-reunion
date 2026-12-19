// Helpers for configuration HTTP endpoints and safe atomic writes to disk.
import fs from 'node:fs';
import path from 'node:path';
import { FAMILIES, readConfig, configPath, validateConfig } from './config.mjs';
import { PORT } from './events.mjs';

export const MAX_CONFIG_BODY = 200 * 1024;

/**
 * Checks whether the Origin header is allowed for the current HTTP request.
 * - GET is always allowed.
 * - PUT /config and PUT /rules allow an absent Origin or 127.0.0.1 / localhost on LLM Reunion's port.
 * - All other writes (including POST /claude) reject any Origin.
 */
export function originAllowed(method, pathname, origin, port = PORT) {
  if (method === 'GET') return true;
  if (!origin) return true;
  if (method === 'PUT' && (pathname === '/config' || pathname === '/rules')) {
    const orig = String(origin).toLowerCase();
    return orig === `http://127.0.0.1:${port}` || orig === `http://localhost:${port}`;
  }
  return false;
}

/**
 * Returns the backup file path next to the configuration file.
 */
export function backupPath(configFile = configPath()) {
  const dir = path.dirname(configFile);
  const ext = path.extname(configFile);
  const base = path.basename(configFile, ext);
  return path.join(dir, `${base}.bak${ext || '.json'}`);
}

/**
 * Builds the GET /config payload without exposing functions in JSON.
 */
export function getConfigData(usageRows = []) {
  const families = Object.entries(FAMILIES).map(([key, f]) => ({
    key,
    label: f.label,
    engine: f.engine,
    effort: f.effort,
  }));
  const quotaGroups = [...new Set(
    (Array.isArray(usageRows) ? usageRows : [])
      .map((r) => r?.group)
      .filter((g) => typeof g === 'string' && g.length > 0),
  )];
  return {
    config: readConfig(),
    families,
    quotaGroups,
    path: configPath(),
  };
}

/**
 * Validates and saves the configuration atomically, creating a backup first.
 */
export function saveConfig(cfg, configFile = configPath()) {
  const errors = validateConfig(cfg);
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  if (fs.existsSync(configFile)) {
    fs.copyFileSync(configFile, backupPath(configFile));
  }

  const tmp = `${configFile}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, configFile);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore errors while cleaning up temporary file
    }
    throw err;
  }

  return { ok: true };
}
