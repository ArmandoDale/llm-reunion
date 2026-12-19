// LLM Reunion installation self-check and config/local file validator.
//   node doctor.mjs
//   node doctor.mjs --json
//   node doctor.mjs --validate <file>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, DATA_DIR, PORT, AGY, installed } from './lib/events.mjs';
import {
  DEFAULT_CONFIG,
  VALID_SIZES,
  configPath,
  localPath,
  validateConfig,
  validateLocal,
  rolesOf,
  chooseEngine,
  engineAvailable,
} from './lib/config.mjs';

const SYMBOLS = { ok: '✓', warn: '!', fail: '✗' };

function stripSchema(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  if (!Object.hasOwn(data, '$schema')) return data;
  const copy = { ...data };
  delete copy.$schema;
  return copy;
}

function readJsonFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { ok: false, error: `cannot read file: ${e.message}` };
  }
  try {
    return { ok: true, data: JSON.parse(raw) };
  } catch (e) {
    return { ok: false, error: `invalid JSON: ${e.message}` };
  }
}

export function checkNode(version = process.versions.node) {
  const major = Number(String(version).split('.')[0]);
  if (Number.isFinite(major) && major >= 24) {
    return { id: 'node', status: 'ok', message: `Node.js v${version}`, fix: null };
  }
  return {
    id: 'node',
    status: 'fail',
    message: `Node.js v${version} (version 24 or newer is required)`,
    fix: 'install Node.js 24 or newer (https://nodejs.org)',
  };
}

export function checkDataDir(dataDir = DATA_DIR) {
  if (!fs.existsSync(dataDir)) {
    return {
      id: 'data-dir',
      status: 'warn',
      message: `${dataDir} does not exist (will be created on first start)`,
      fix: `start a Claude Code session with LLM Reunion, or create ${dataDir}`,
    };
  }
  try {
    if (!fs.statSync(dataDir).isDirectory()) {
      return {
        id: 'data-dir',
        status: 'fail',
        message: `${dataDir} exists but is not a directory`,
        fix: `remove or rename ${dataDir}, or set LLM_REUNION_HOME to a directory`,
      };
    }
    const probe = path.join(dataDir, `.doctor-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.tmp`);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return { id: 'data-dir', status: 'ok', message: `${dataDir} (writable)`, fix: null };
  } catch (e) {
    return {
      id: 'data-dir',
      status: 'fail',
      message: `${dataDir} is not writable (${e.message})`,
      fix: `grant write permissions to ${dataDir} or set LLM_REUNION_HOME to a writable folder`,
    };
  }
}

export function checkConfig(file = configPath(), root = ROOT) {
  if (!fs.existsSync(file)) {
    const { thinker, executor } = rolesOf(DEFAULT_CONFIG);
    return {
      id: 'config',
      status: 'ok',
      message: `using the default config (mode=${DEFAULT_CONFIG.mode}, thinker=${thinker}, executor=${executor})`,
      fix: null,
    };
  }
  const parsed = readJsonFile(file);
  if (!parsed.ok) {
    return {
      id: 'config',
      status: 'fail',
      message: `${file}: ${parsed.error}`,
      fix: `fix JSON syntax in ${file} or copy a preset from ${path.join(root, 'presets')}`,
    };
  }
  const cfg = stripSchema(parsed.data);
  const errors = validateConfig(cfg);
  if (errors.length > 0) {
    return {
      id: 'config',
      status: 'fail',
      message: `${file}: ${errors.join('; ')}`,
      fix: `fix the errors in ${file} and re-check with: node ${path.join(root, 'doctor.mjs')} --validate ${file}`,
    };
  }
  const { thinker, executor } = rolesOf(cfg);
  return {
    id: 'config',
    status: 'ok',
    message: `valid (mode=${cfg.mode}, thinker=${thinker}, executor=${executor})`,
    fix: null,
  };
}

export function checkLocal(file = localPath(), root = ROOT) {
  if (!fs.existsSync(file)) {
    return { id: 'local', status: 'ok', message: 'no excluded folders', fix: null };
  }
  const parsed = readJsonFile(file);
  if (!parsed.ok) {
    return {
      id: 'local',
      status: 'fail',
      message: `${file}: ${parsed.error}`,
      fix: `fix JSON syntax in ${file}`,
    };
  }
  const local = stripSchema(parsed.data);
  const errors = validateLocal(local);
  if (errors.length > 0) {
    return {
      id: 'local',
      status: 'fail',
      message: `${file}: ${errors.join('; ')}`,
      fix: `fix the errors in ${file} and re-check with: node ${path.join(root, 'doctor.mjs')} --validate ${file}`,
    };
  }
  const count = local.folders.length;
  return {
    id: 'local',
    status: 'ok',
    message: `${count} ${count === 1 ? 'folder' : 'folders'} configured`,
    fix: null,
  };
}

export async function checkServer({ port = PORT, root = ROOT, fetchImpl = fetch, timeoutMs = 2000 } = {}) {
  const url = `http://127.0.0.1:${port}/ping`;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    const body = (await res.text()).trim();
    if (res.ok && body === 'llm-reunion') {
      return { id: 'server', status: 'ok', message: `running on http://127.0.0.1:${port}`, fix: null };
    }
    return {
      id: 'server',
      status: 'warn',
      message: `unexpected response from ${url} (HTTP ${res.status})`,
      fix: `it starts with the next Claude Code session, or run: node ${path.join(root, 'server.mjs')}`,
    };
  } catch {
    return {
      id: 'server',
      status: 'warn',
      message: `not reachable on http://127.0.0.1:${port}`,
      fix: `it starts with the next Claude Code session, or run: node ${path.join(root, 'server.mjs')}`,
    };
  }
}

export async function fetchQuotaRows({ port = PORT, fetchImpl = fetch, timeoutMs = 2000 } = {}) {
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/usage`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data?.rows) ? data.rows : [];
  } catch {
    return [];
  }
}

export function checkClaude({ isInstalled = installed } = {}) {
  if (isInstalled('claude')) {
    return { id: 'claude', status: 'ok', message: 'claude CLI found on PATH', fix: null };
  }
  return {
    id: 'claude',
    status: 'warn',
    message: 'claude CLI not found on PATH (Claude engines need the claude CLI on PATH)',
    fix: 'install Claude Code and ensure the "claude" command is on PATH',
  };
}

export function checkAgy(cfg, { isInstalled = installed, defaultAgy = AGY } = {}) {
  if (!cfg || typeof cfg !== 'object' || !cfg.profiles || typeof cfg.profiles !== 'object' || Array.isArray(cfg.profiles)) {
    return {
      id: 'agy',
      status: 'warn',
      message: 'cannot check agy profiles (config is invalid)',
      fix: 'fix config.json first',
    };
  }
  const agyProfiles = Object.entries(cfg.profiles)
    .filter(([, p]) => p && typeof p === 'object' && p.type === 'agy');
  if (agyProfiles.length === 0) {
    return { id: 'agy', status: 'ok', message: 'no agy profiles configured', fix: null };
  }
  const missing = [];
  const found = [];
  for (const [name, p] of agyProfiles) {
    const cmd = p.executable || defaultAgy;
    if (isInstalled(cmd)) found.push(`${name} (${cmd})`);
    else missing.push(`${name} (${cmd})`);
  }
  if (missing.length > 0) {
    return {
      id: 'agy',
      status: 'warn',
      message: `not installed for ${missing.join(', ')} — Gemini engines will be skipped`,
      fix: 'install the Antigravity CLI (agy) and sign in',
    };
  }
  return { id: 'agy', status: 'ok', message: `installed for ${found.join(', ')}`, fix: null };
}

export function checkEngines(cfg, { quota = [], available } = {}) {
  if (!cfg || typeof cfg !== 'object') {
    return {
      id: 'engines',
      status: 'fail',
      message: 'cannot choose engines (config is invalid)',
      fix: 'fix config.json first',
    };
  }
  const avail = available || engineAvailable(cfg);
  const picks = [];
  const missing = [];
  for (const size of VALID_SIZES) {
    try {
      const choice = chooseEngine(cfg, { size, quota, available: avail });
      if (choice.engine) {
        picks.push(`${size}=${choice.engine.id}`);
      } else {
        picks.push(`${size}=none`);
        missing.push(size);
      }
    } catch (e) {
      picks.push(`${size}=error(${e.message})`);
      missing.push(size);
    }
  }
  if (missing.length > 0) {
    return {
      id: 'engines',
      status: 'fail',
      message: `${picks.join(', ')} (no engine available for: ${missing.join(', ')})`,
      fix: 'ensure every task size in policy.order has at least one available engine or install the missing CLI',
    };
  }
  return { id: 'engines', status: 'ok', message: picks.join(', '), fix: null };
}

export function checkProfiles(cfg) {
  if (!cfg || typeof cfg !== 'object' || !cfg.profiles || typeof cfg.profiles !== 'object' || Array.isArray(cfg.profiles)) {
    return {
      id: 'profiles',
      status: 'warn',
      message: 'cannot check profiles (config is invalid)',
      fix: 'fix config.json first',
    };
  }
  const withDir = Object.entries(cfg.profiles)
    .filter(([, p]) => p && typeof p === 'object' && p.type === 'claude-code' && p.configDir);
  if (withDir.length === 0) {
    return { id: 'profiles', status: 'ok', message: 'no custom claude-code configDir configured', fix: null };
  }
  const missing = [];
  for (const [name, p] of withDir) {
    const dir = String(p.configDir);
    let exists = false;
    try {
      exists = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
    } catch {
      exists = false;
    }
    if (!exists) missing.push({ name, dir });
  }
  if (missing.length > 0) {
    return {
      id: 'profiles',
      status: 'warn',
      message: missing.map((m) => `${m.name}: folder not found (${m.dir})`).join('; '),
      fix: missing.map((m) => `CLAUDE_CONFIG_DIR=${m.dir} claude then /login`).join('; '),
    };
  }
  return {
    id: 'profiles',
    status: 'ok',
    message: `${withDir.length} custom claude-code ${withDir.length === 1 ? 'configDir exists' : 'configDirs exist'}`,
    fix: null,
  };
}

export function validateFile(filePath) {
  const parsed = readJsonFile(filePath);
  if (!parsed.ok) {
    return { ok: false, kind: null, errors: [parsed.error] };
  }
  const data = parsed.data;
  const isLocal = Boolean(data && typeof data === 'object' && !Array.isArray(data) && Object.hasOwn(data, 'folders'));
  const kind = isLocal ? 'local' : 'config';
  const cleaned = stripSchema(data);
  const errors = isLocal ? validateLocal(cleaned) : validateConfig(cleaned);
  return { ok: errors.length === 0, kind, errors };
}

function loadActiveConfig(file) {
  if (!fs.existsSync(file)) return structuredClone(DEFAULT_CONFIG);
  const parsed = readJsonFile(file);
  if (!parsed.ok) return null;
  const cleaned = stripSchema(parsed.data);
  return cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned) ? cleaned : null;
}

export async function runChecks({
  nodeVersion = process.versions.node,
  dataDir = DATA_DIR,
  cfgFile = configPath(),
  locFile = localPath(),
  port = PORT,
  root = ROOT,
  fetchImpl = fetch,
  isInstalled = installed,
  defaultAgy = AGY,
} = {}) {
  const nodeCheck = checkNode(nodeVersion);
  const dataDirCheck = checkDataDir(dataDir);
  const configCheck = checkConfig(cfgFile, root);
  const localCheck = checkLocal(locFile, root);
  const serverCheck = await checkServer({ port, root, fetchImpl });
  const claudeCheck = checkClaude({ isInstalled });

  const cfg = loadActiveConfig(cfgFile);
  const agyCheck = checkAgy(cfg, { isInstalled, defaultAgy });
  const quota = serverCheck.status === 'ok' ? await fetchQuotaRows({ port, fetchImpl }) : [];
  const available = cfg
    ? (isInstalled === installed && defaultAgy === AGY
      ? engineAvailable(cfg)
      : (engine) => {
        const profile = cfg.profiles?.[engine.profile];
        if (profile?.type !== 'agy') return true;
        return isInstalled(profile.executable || defaultAgy);
      })
    : undefined;
  const enginesCheck = checkEngines(cfg, { quota, available });
  const profilesCheck = checkProfiles(cfg);

  const checks = [
    nodeCheck,
    dataDirCheck,
    configCheck,
    localCheck,
    serverCheck,
    claudeCheck,
    agyCheck,
    enginesCheck,
    profilesCheck,
  ];
  const ok = checks.every((c) => c.status !== 'fail');
  return { ok, checks };
}

export function formatReport({ checks }) {
  const lines = [];
  for (const c of checks) {
    lines.push(`${SYMBOLS[c.status] || '?'} ${c.id}  ${c.message}`);
    if (c.status !== 'ok' && c.fix) {
      lines.push(`  fix: ${c.fix}`);
    }
  }
  return lines.join('\n');
}

const HELP = `Usage: node doctor.mjs [options]
  --json               Print check results as JSON
  --validate <file>    Validate a config.json or local.json file and exit
  -h, --help           Show this help`;

async function main(argv = process.argv.slice(2)) {
  let jsonMode = false;
  let validateTarget = null;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      console.log(HELP);
      return 0;
    }
    if (a === '--json') {
      jsonMode = true;
      continue;
    }
    if (a === '--validate') {
      const target = argv[i + 1];
      if (!target || target.startsWith('--')) {
        console.error('missing file path for --validate');
        return 1;
      }
      validateTarget = target;
      i++;
      continue;
    }
    console.error(`unrecognized argument: ${a}\n\n${HELP}`);
    return 1;
  }

  if (validateTarget !== null) {
    const res = validateFile(validateTarget);
    if (jsonMode) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.ok) {
      console.log('✓ valid');
    } else {
      for (const err of res.errors) console.log(`✗ ${err}`);
    }
    return res.ok ? 0 : 1;
  }

  const report = await runChecks();
  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatReport(report));
  }
  return report.ok ? 0 : 1;
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  // exitCode, not exit(): on Windows exiting while fetch handles close aborts the process.
  process.exitCode = await main();
}
