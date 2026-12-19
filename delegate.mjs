// delegate.mjs: Claude delegates a task to an executor agent (agy or claude) and LLM Reunion logs every step.
//
//   node <plugin>/delegate.mjs --size medium --folder <repo> --file TASK.md
//   node <plugin>/delegate.mjs --model claude-sonnet --task "Explain module X"
//   node <plugin>/delegate.mjs --continue <conversation_id> --task "Fix: test Y fails"
//
// Prints only the summary for Claude on stdout: status, duration, tokens, answer, git diff --stat.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { AGY, EVENTS_FILE, PORT, write } from './lib/events.mjs';
import {
  EXECUTOR_AUTO, FAMILIES, VALID_MODES, VALID_SIZES,
  readConfig, readLocal, folderRule, rolesOf, chooseEngine, validateConfig, engineAvailable,
} from './lib/config.mjs';

// Commands the agent may run without asking (agy regexes, anchored at start and end).
// In headless mode, agy automatically denies anything not listed here.
const BASE_ALLOWED = [
  'node --test( .*)?',
  'npm (test|run (test|lint|build|typecheck))( .*)?',
  'npx (vitest run|jest|tsc --noEmit|eslint)( .*)?',
  'tsc --noEmit( .*)?',
  'claude plugin (validate|test) .*',
  'mvn( -q)? (test|verify|compile)( .*)?',
  '(python -m )?pytest( .*)?',
  'git (status|diff|log|show|ls-files|grep|blame|branch|rev-parse)( .*)?',
  '(ls|dir|pwd|cat|type|head|tail|wc|find|findstr|where|which)( .*)?',
  '(node|npm|npx|python|java|mvn|git) (-v|--version)',
  'node --check( .*)?',
  '(Get-ChildItem|Get-Content|Get-Item|Select-String|Test-Path|Resolve-Path|Measure-Object|gci|gc)( .*)?',
];
const DENIED = [
  'git (push|commit|reset|rebase|checkout|switch|clean|merge|pull|fetch|clone|remote|tag|stash)( .*)?',
  '(rm|rmdir|del|rd|Remove-Item|format)( .*)?',
];

const CLAUDE_BASH_PREFIXES = [
  'node --test',
  'npm test',
  'npm run test',
  'npm run lint',
  'npm run build',
  'npx tsc --noEmit',
  'tsc --noEmit',
  'git status',
  'git diff',
  'git log',
  'git show',
  'git ls-files',
];
const CLAUDE_BASE_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep'];
const CLAUDE_DISALLOWED = [
  'Bash(git push:*)',
  'Bash(git commit:*)',
  'Bash(git reset:*)',
  'Bash(rm:*)',
  'WebFetch',
  'WebSearch',
];

const HELP = `Usage: node delegate.mjs [options]
  --model        hydrogen | neon | carbon | orchestrator | opus | sonnet |
                 claude-sonnet | claude-opus | claude-haiku | auto          (default: roles.executor from config)
  --effort       low | medium | high | xhigh                                (default: medium, agy only)
  --profile      claude-code profile name in config.json                    (default: primary profile)
  --size         small | medium | large                                     (required with --model auto or --choose)
  --mode         saver | balanced | max                                     (default: from config)
  --choose       print only the choice as JSON (with --size/--mode) and exit
  --folder       working folder for the agent                               (default: current directory)
  --file         file containing the task (e.g. TASK.md)
  --task         task text (alternative to --file)
  --title        short title to display in LLM Reunion
  --name         agent name (default: Hydrogen-1, Hydrogen-2, ...)
  --edit-mode    accept-edits | plan                                        (default: accept-edits)
  --timeout      maximum minutes                                            (default: 30)
  --continue     conversation_id of a previous delegation, to send corrections
  --redo         id of a previous delegation to re-run with another --model
  --stop         id of a running delegation to stop
  --wait         id of a delegation: wait for completion and print the outcome (up to --timeout minutes, default 60)
  --background   start delegation in the background, print {"id":"..."} and exit immediately
  --session      Claude Code session id that is delegating                  (default: CLAUDE_CODE_SESSION_ID)
  --allow        extra allowed commands, as regexes separated by ;;         (e.g. "dotnet test( .*)?;;make check")
  --no-commands  the agent cannot run any commands`;

function parseArgs(v) {
  const a = {};
  for (let i = 0; i < v.length; i++) {
    const k = v[i];
    if (k === '-h' || k === '--help') { a.help = true; continue; }
    if (k === '--background') { a.background = true; continue; }
    if (k === '--choose') { a.choose = true; continue; }
    if (k === '--no-commands') { a['no-commands'] = true; continue; }
    if (!k.startsWith('--')) throw new Error(`unrecognized argument: ${k}`);
    const val = v[i + 1];
    if (val === undefined || val.startsWith('--')) throw new Error(`missing value for ${k}`);
    a[k.slice(2)] = val;
    i++;
  }
  return a;
}

function generateId() {
  return 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

function previousEvents() {
  try {
    return fs.readFileSync(EVENTS_FILE, 'utf8').split('\n')
      .filter((r) => r.includes('"source":"delegate"'))
      .map((r) => { try { return JSON.parse(r); } catch { return null; } })
      .filter(Boolean);
  } catch { return []; }
}

function readStdin() {
  return new Promise((ok) => {
    let s = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { s += d; });
    process.stdin.on('end', () => ok(s));
  });
}

function git(folder, ...args) {
  try {
    return execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return null; }
}

const fmtDuration = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${s.toFixed(1)} s`);
const fmtTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

async function readUsageQuota() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/usage`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data?.rows) || data.rows.length === 0) {
      const detail = data?.error ? ` (${data.error})` : '';
      console.error(`[llm-reunion] /usage returned no quota${detail}: quota unknown, assuming all engines are available`);
      return null;
    }
    return data.rows;
  } catch (e) {
    console.error(`[llm-reunion] /usage server unreachable (${e.message}): quota unknown, assuming all engines are available`);
    return null;
  }
}

function validateChoiceParams(a) {
  if (!a.size) {
    console.error(`missing --size (${VALID_SIZES.join(' | ')})`);
    process.exit(2);
  }
  if (!VALID_SIZES.includes(a.size)) {
    console.error(`invalid size: ${a.size} (allowed values: ${VALID_SIZES.join(', ')})`);
    process.exit(2);
  }
  if (a.mode && !VALID_MODES.includes(a.mode)) {
    console.error(`invalid mode: ${a.mode} (allowed values: ${VALID_MODES.join(', ')})`);
    process.exit(2);
  }
}

// ---- Setup -------------------------------------------------------------------------------------
let arg;
try { arg = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`${e.message}\n\n${HELP}`); process.exit(2); }
if (arg.help) { console.log(HELP); process.exit(0); }

let cfg;
try {
  cfg = readConfig();
} catch (e) {
  console.error(`error reading configuration: ${e.message}`);
  process.exit(2);
}
const configErrors = validateConfig(cfg);
if (configErrors.length) {
  console.error('invalid configuration:\n' + configErrors.map((e) => `  - ${e}`).join('\n'));
  process.exit(2);
}

if (arg.choose) {
  validateChoiceParams(arg);
  const quota = await readUsageQuota();
  const choice = chooseEngine(cfg, { size: arg.size, mode: arg.mode, quota, available: engineAvailable(cfg) });
  console.log(JSON.stringify(choice, null, 2));
  process.exit(0);
}

const previous = previousEvents();

// ---- --stop ------------------------------------------------------------------------------------
if (arg.stop) {
  const taskEv = previous.find((e) => e.type === 'task' && e.id === arg.stop);
  if (!taskEv) {
    console.error(`delegation not found: ${arg.stop}`);
    process.exit(2);
  }
  const endEv = previous.find((e) => e.type === 'end' && e.id === arg.stop);
  if (endEv) {
    console.log('already finished');
    process.exit(0);
  }
  const pid = taskEv.pid;
  if (!pid) {
    console.error(`pid not available for delegation ${arg.stop}`);
    process.exit(2);
  }
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
  } else {
    try { process.kill(-pid, 'SIGTERM'); } catch {
      try { process.kill(pid, 'SIGTERM'); } catch {}
    }
  }
  const duration = taskEv.t ? Math.max(0, (Date.now() - Date.parse(taskEv.t)) / 1000) : 0;
  write({ source: 'delegate', type: 'end', id: arg.stop, status: 'CANCELLED', code: null, duration });
  console.log('stopped');
  process.exit(0);
}

// ---- --wait ------------------------------------------------------------------------------------
// Waits for a delegation launched with --background and prints its outcome: no manual log searching.
if (arg.wait) {
  const deadline = Date.now() + Number(arg.timeout || 60) * 60_000;
  for (;;) {
    const all = previousEvents();
    const endEv = all.find((e) => e.type === 'end' && e.id === arg.wait);
    if (endEv) {
      const answers = all.filter((e) => e.id === arg.wait && e.type === 'answer');
      const last = answers.at(-1);
      console.log(JSON.stringify({
        id: arg.wait,
        status: endEv.status,
        duration: endEv.duration,
        diffstat: endEv.diffstat || '',
        new_files: endEv.new_files || [],
        conversation_id: endEv.conversation_id || null,
        answer: last?.text ?? last?.answer ?? '',
      }, null, 2));
      process.exit(endEv.status === 'SUCCESS' ? 0 : 1);
    }
    if (!all.some((e) => e.type === 'task' && e.id === arg.wait)) {
      console.error(`delegation not found: ${arg.wait}`);
      process.exit(2);
    }
    if (Date.now() > deadline) {
      console.error(`delegation ${arg.wait} is still running`);
      process.exit(4);
    }
    await new Promise((ok) => setTimeout(ok, 5000));
  }
}

// ---- --redo ------------------------------------------------------------------------------------
let redoOrigin = null;
if (arg.redo) {
  if (!arg.model) {
    console.error('--model is required with --redo');
    process.exit(2);
  }
  redoOrigin = previous.find((e) => e.type === 'task' && e.id === arg.redo);
  if (!redoOrigin) {
    console.error(`delegation not found: ${arg.redo}`);
    process.exit(2);
  }
  arg.continue = null;
}

// Without --model, roles.executor from config decides (see below, after --continue).
let familyName = arg.model ? arg.model.toLowerCase() : '';
let name = arg.name;
let folder = path.resolve(arg.folder || redoOrigin?.folder || process.cwd());

// With --continue, resume the same agent, folder, and model.
if (arg.continue) {
  const startEv = previous.find((e) => e.type === 'start' && e.conversation_id === arg.continue);
  const origin = startEv && previous.find((e) => e.type === 'task' && e.id === startEv.id);
  if (origin) {
    name = name || origin.agent;
    if (!arg.model) familyName = origin.family;
    if (!arg.folder) folder = origin.folder;
    if (!arg.effort && origin.effort) arg.effort = origin.effort;
    if (!arg.profile && origin.profile) arg.profile = origin.profile;
  }
}

let autoChoice = null;
let autoProfile = null;
if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) { console.error(`folder does not exist: ${folder}`); process.exit(2); }

// Excluded folders (local.json): delegation does not start and the refusal is logged in LLM Reunion.
let rule;
try {
  rule = folderRule(folder, readLocal());
} catch (e) {
  console.error(`error reading local.json: ${e.message}`);
  process.exit(2);
}
if (!rule.delegable) {
  const reason = `folder excluded from delegation: ${rule.rule.path}${rule.rule.note ? ' (' + rule.rule.note + ')' : ''}`;
  write({
    source: 'delegate', type: 'refused', folder, reason, title: arg.title || null,
    session: arg.session || process.env.CLAUDE_CODE_SESSION_ID || null,
  });
  console.error(`${reason}. To allow it: "delegable": true in local.json.`);
  process.exit(3);
}

if (!familyName) {
  const { executor } = rolesOf(cfg);
  const fixed = executor !== EXECUTOR_AUTO ? cfg.engines.find((m) => m.id === executor) : null;
  if (fixed) {
    familyName = fixed.model;
    autoProfile = fixed.profile;
    autoChoice = { engine: fixed.id, reason: 'executor fixed in config (roles.executor)', skipped: [] };
  } else {
    familyName = 'auto';
    if (!arg.size) arg.size = 'medium';
  }
}
if (familyName === 'auto') {
  validateChoiceParams(arg);
  const quota = await readUsageQuota();
  const choice = chooseEngine(cfg, { size: arg.size, mode: arg.mode, quota, available: engineAvailable(cfg) });
  if (!choice.engine) {
    console.error(choice.reason);
    process.exit(2);
  }
  autoChoice = { engine: choice.engine.id, reason: choice.reason, skipped: choice.skipped };
  familyName = choice.engine.model;
  autoProfile = choice.engine.profile;
  if (!arg.effort && choice.effort) arg.effort = choice.effort;
}

const family = FAMILIES[familyName];
if (!family) { console.error(`unknown model: ${familyName}\n\n${HELP}`); process.exit(2); }
const isClaude = family.engine === 'claude';

const primaryClaudeProfile = Object.entries(cfg.profiles)
  .find(([, p]) => p.type === 'claude-code' && p.primary)?.[0]
  || Object.entries(cfg.profiles).find(([, p]) => p.type === 'claude-code')?.[0]
  || null;

if (arg.profile && !isClaude) {
  console.error('--profile is only valid with Claude models');
  process.exit(2);
}
const profile = isClaude ? (arg.profile || autoProfile || primaryClaudeProfile) : null;
const profileObj = profile ? cfg.profiles[profile] : null;
if (isClaude) {
  const claudeProfiles = Object.entries(cfg.profiles)
    .filter(([, p]) => p.type === 'claude-code')
    .map(([k]) => k);
  if (!profileObj) {
    console.error(`unknown profile: ${profile} (use ${claudeProfiles.join(' or ')})`);
    process.exit(2);
  }
  if (profileObj.type !== 'claude-code') {
    console.error(`profile "${profile}" is not of type claude-code (it is "${profileObj.type}")`);
    process.exit(2);
  }
  if (profileObj.configDir) {
    if (!fs.existsSync(profileObj.configDir) || !fs.statSync(profileObj.configDir).isDirectory()) {
      console.error(`profile ${profile} is not configured: open a terminal, set CLAUDE_CONFIG_DIR=${profileObj.configDir}, run claude and do /login`);
      process.exit(2);
    }
  }
}

const agyProfileName = !isClaude
  ? (autoProfile || cfg.engines.find((m) => m.model === familyName)?.profile || Object.entries(cfg.profiles).find(([, p]) => p.type === 'agy')?.[0])
  : null;
const agyProfile = agyProfileName ? cfg.profiles[agyProfileName] : null;
const agyProfileExe = agyProfile?.executable;
const agyCommand = agyProfileExe && (!/[\\/]/.test(agyProfileExe) || fs.existsSync(agyProfileExe))
  ? agyProfileExe
  : AGY;

const effort = family.effort.length ? (arg.effort || family.base) : null;
if (effort && !family.effort.includes(effort)) {
  console.error(`effort ${effort} is not available for ${family.label}: ${family.effort.join(', ')}`);
  process.exit(2);
}
const modelId = family.id(effort);

let task = '';
if (redoOrigin) task = redoOrigin.text || '';
else if (arg.file) task = fs.readFileSync(path.resolve(arg.file), 'utf8');
else if (arg.task) task = arg.task;
else if (!arg.background && !process.stdin.isTTY) task = await readStdin();
task = task.trim();
if (!task) { console.error(`missing task: use --file or --task\n\n${HELP}`); process.exit(2); }

const id = arg.id || generateId();

// ---- --background ------------------------------------------------------------------------------
if (arg.background) {
  const script = fileURLToPath(import.meta.url);
  const argsWithoutBg = process.argv.slice(2).filter((x) => x !== '--background');
  if (!arg.id) argsWithoutBg.push('--id', id);
  const detached = spawn(process.execPath, [script, ...argsWithoutBg], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  detached.unref();
  console.log(JSON.stringify({ id }));
  process.exit(0);
}

if (!name) {
  const seen = new Set(previous.filter((e) => e.type === 'task' && e.family === familyName).map((e) => e.agent));
  name = `${family.label}-${seen.size + 1}`;
}

const editMode = arg['edit-mode'] || redoOrigin?.mode || 'accept-edits';
const minutes = Number(arg.timeout || 30);
const title = arg.title
  || (redoOrigin ? `redo: ${redoOrigin.title || 'task'}` : null)
  || task.split('\n').find((r) => r.trim())?.replace(/^#+\s*/, '').slice(0, 80)
  || 'task';

const allowed = isClaude
  ? [...CLAUDE_BASE_TOOLS, ...(arg['no-commands'] ? [] : CLAUDE_BASH_PREFIXES.map((p) => `Bash(${p}:*)`))]
  : (arg['no-commands'] ? [] : [...BASE_ALLOWED, ...(arg.allow ? arg.allow.split(';;').map((r) => r.trim()).filter(Boolean) : [])]);
const denied = isClaude
  ? [...CLAUDE_DISALLOWED, ...(arg['no-commands'] ? ['Bash'] : [])]
  : DENIED;

const permissions = {
  permissions: {
    allow: allowed.map((r) => `command(regex:${r})`),
    deny: denied.map((r) => `command(regex:${r})`),
  },
};

const preamble = arg.continue
  ? 'Corrections and feedback from Claude, who coordinates the work and reviewed what you did:\n\n'
  : [
    'You are an executor agent. The task comes from Claude, who coordinates the work and will review everything you do.',
    'Rules:',
    `- Work only inside this folder: ${folder}`,
    '- Do only what the task asks. If something is unclear, take the simplest path and mention it at the end.',
    '- Do not run commit, push, rebase, or other git operations that change history.',
    !arg['no-commands']
      ? '- You may only run test, build, and read-only git commands. Others will be denied: if you need one, mention it in the summary instead of retrying.'
      : '- You cannot run any commands: only read and edit files.',
    '- To explore, use the built-in tools (list_dir, find_by_name, view_file, grep_search), not the terminal: a denied command immediately terminates the whole session.',
    '- At the end, write a brief summary: files touched, what you did, what you could not do, and any doubts.',
    '',
    'TASK:',
    '',
  ].join('\n');
const prompt = preamble + task;

const gitHead = git(folder, 'rev-parse', 'HEAD');

const taskEvent = {
  source: 'delegate', type: 'task', id, pid: process.pid, engine: family.engine,
  agent: name, family: familyName, model: modelId, effort,
  folder, size: arg.size || null, title, text: task, prompt, mode: editMode, timeout_min: minutes, continues: arg.continue || null, git_head: gitHead,
  allowed, denied,
  // The delegating Claude Code session: the panel shows only its own.
  // From Bash it arrives automatically (CLAUDE_CODE_SESSION_ID); panel buttons pass --session.
  session: arg.session || process.env.CLAUDE_CODE_SESSION_ID || null,
};
if (isClaude) taskEvent.profile = profile;
if (arg.redo) taskEvent.redo_of = arg.redo;
if (autoChoice) taskEvent.choice = autoChoice;
write(taskEvent);

// ---- Execution ---------------------------------------------------------------------------------
let command;
let fallbackCommand = null;
let args;
const env = isClaude && profileObj?.configDir
  ? { ...process.env, CLAUDE_CONFIG_DIR: profileObj.configDir }
  : process.env;

if (isClaude) {
  // On Windows claude is a .cmd: bypass it and launch the real executable directly without cmd.exe
  // (cmd.exe would mangle tasks containing quotes or newlines).
  const npmExe = path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  command = process.platform === 'win32' && fs.existsSync(npmExe) ? npmExe : 'claude';
  const claudePermMode = editMode === 'plan' ? 'plan' : 'acceptEdits';
  args = [
    '-p', prompt,
    '--output-format', 'stream-json',
    '--verbose',
    '--model', modelId,
    '--permission-mode', claudePermMode,
    '--allowedTools', allowed.join(','),
    '--disallowedTools', denied.join(','),
    '--settings', '{"disableAllHooks":true}',
  ];
  if (arg.continue) args.push('--resume', arg.continue);
} else {
  command = agyCommand;
  args = ['-p', prompt, '--model', modelId, '--output-format', 'stream-json', '--mode', editMode,
    '--print-timeout', `${minutes * 60}s`, '--disable-slash-commands', '--settings', JSON.stringify(permissions)];
  if (arg.continue) args.push('--conversation', arg.continue);
}

const startedAt = Date.now();
let result = null;
let conversation = arg.continue || null;
let stderrText = '';
const texts = new Map();
const deniedSteps = [];
const activeTools = new Map();
let stepIndex = 0;

let child;
let cancelled = false;

const killTimer = setTimeout(() => { child?.kill(); }, (minutes * 60 + 60) * 1000);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { cancelled = true; child?.kill(); });
}

function extractContentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => (typeof c === 'string' ? c : (c?.text ?? JSON.stringify(c)))).join('\n');
  }
  return content != null ? String(content) : '';
}

function handleAgyLine(o) {
  if (o.event === 'init') {
    conversation = o.conversation_id || conversation;
    write({
      source: 'delegate', type: 'start', id, conversation_id: conversation,
      model: o.init?.model, tools: o.init?.tools?.length || 0, permissions: o.init?.permission_mode,
      child_pid: child?.pid ?? null,
    });
    return;
  }
  if (o.event === 'step_update') {
    const s = o.step_update || {};
    if (s.step_type === 'user_input') return;
    if (s.text_delta) texts.set(s.step_index, (texts.get(s.step_index) || '') + s.text_delta);
    const errMsg = s.tool_info?.error?.message || '';
    if (s.state === 'ERROR' && /permission/i.test(errMsg)) {
      const p = s.tool_info?.parameters || {};
      deniedSteps.push(p.CommandLine || p.command || JSON.stringify(p));
    }
    if (s.step_type === 'tool' || s.state === 'DONE' || s.state === 'ERROR') {
      write({
        source: 'delegate', type: 'step', id, index: s.step_index, status: s.state, kind: s.step_type,
        tool: s.tool_name || s.tool_info?.name || null, params: s.tool_info?.parameters || null,
        output: s.tool_info?.output ?? null, error: s.tool_info?.error?.message || null,
        duration: s.duration_seconds ?? null, usage: s.usage || null,
      });
    }
    if ((s.state === 'DONE' || s.state === 'ERROR') && texts.has(s.step_index)) {
      write({ source: 'delegate', type: 'text', id, index: s.step_index, text: texts.get(s.step_index) });
      texts.delete(s.step_index);
    }
    return;
  }
  if (o.event === 'result') {
    result = o.result || {};
    // agy reports SUCCESS even when it stops because a command was denied: fix it.
    if (result.status === 'SUCCESS' && result.denied_actions?.length && !String(result.response || '').trim()) {
      result.status = 'BLOCKED';
    }
    write({
      source: 'delegate', type: 'answer', id, status: result.status, text: result.response,
      duration: result.duration_seconds, usage: result.usage, turns: result.num_turns,
      denied: result.denied_actions || null,
    });
    return;
  }
  write({ source: 'delegate', type: 'raw', id, data: o });
}

function handleClaudeLine(o) {
  if (o.type === 'system' && o.subtype === 'init') {
    conversation = o.session_id || conversation;
    write({
      source: 'delegate', type: 'start', id, conversation_id: conversation,
      model: o.model || modelId, tools: Array.isArray(o.tools) ? o.tools.length : 0,
      permissions: o.permissionMode || (editMode === 'plan' ? 'plan' : 'acceptEdits'),
      child_pid: child?.pid ?? null,
    });
    return;
  }
  if (o.type === 'assistant') {
    const blocks = Array.isArray(o.message?.content) ? o.message.content : [];
    for (const b of blocks) {
      if (b.type === 'tool_use') {
        const idx = ++stepIndex;
        activeTools.set(b.id, { index: idx, tool: b.name || null, params: b.input || null, started: Date.now() });
        write({
          source: 'delegate', type: 'step', id, index: idx, status: 'ACTIVE', kind: 'tool',
          tool: b.name || null, params: b.input || null,
          output: null, error: null, duration: null, usage: o.message?.usage || null,
        });
      } else if (b.type === 'text' && b.text) {
        write({ source: 'delegate', type: 'text', id, index: ++stepIndex, text: b.text });
      }
    }
    return;
  }
  if (o.type === 'user') {
    const blocks = Array.isArray(o.message?.content) ? o.message.content : [];
    for (const b of blocks) {
      if (b.type !== 'tool_result') continue;
      const t = activeTools.get(b.tool_use_id);
      activeTools.delete(b.tool_use_id);
      const outText = extractContentText(b.content);
      const output = outText.length > 300 ? outText.slice(0, 300) : outText;
      const isErr = Boolean(b.is_error);
      const toolDuration = t ? (Date.now() - t.started) / 1000 : null;
      if (isErr && /permission|denied|not allowed/i.test(outText)) {
        const p = t?.params || {};
        deniedSteps.push(p.command || p.CommandLine || JSON.stringify(p));
      }
      write({
        source: 'delegate', type: 'step', id, index: t?.index ?? ++stepIndex,
        status: isErr ? 'ERROR' : 'DONE', kind: 'tool',
        tool: t?.tool || null, params: t?.params || null,
        output, error: isErr ? output : null, duration: toolDuration, usage: null,
      });
    }
    return;
  }
  if (o.type === 'result') {
    conversation = o.session_id || conversation;
    const u = o.usage || {};
    const inputTokens = u.input_tokens || 0;
    const outputTokens = u.output_tokens || 0;
    const cacheReadTokens = u.cache_read_input_tokens || 0;
    const usage = {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cache_read_tokens: cacheReadTokens,
      total_tokens: inputTokens + outputTokens,
    };
    const answerStatus = o.is_error ? 'ERROR' : 'SUCCESS';
    const answerDuration = typeof o.duration_ms === 'number' ? o.duration_ms / 1000 : null;
    result = {
      status: answerStatus,
      response: o.result || '',
      duration_seconds: answerDuration,
      usage,
      num_turns: o.num_turns ?? null,
    };
    write({
      source: 'delegate', type: 'answer', id, status: answerStatus, text: o.result ?? '',
      duration: answerDuration, usage, turns: o.num_turns ?? null,
      denied: null, cost_usd: o.total_cost_usd ?? null,
    });
    return;
  }
  write({ source: 'delegate', type: 'raw', id, data: o });
}

function launch(cmd, fallback) {
  const useShell = process.platform === 'win32' && /\.cmd$/i.test(cmd);
  const f = spawn(cmd, args, { cwd: folder, windowsHide: true, env, shell: useShell, stdio: ['ignore', 'pipe', 'pipe'] });
  let retried = false;

  readline.createInterface({ input: f.stdout }).on('line', (line) => {
    if (!line.trim()) return;
    let o;
    try { o = JSON.parse(line); } catch { write({ source: 'delegate', type: 'stdout', id, text: line }); return; }
    if (isClaude) handleClaudeLine(o);
    else handleAgyLine(o);
  });

  f.stderr.setEncoding('utf8');
  f.stderr.on('data', (d) => {
    stderrText += d;
    write({ source: 'delegate', type: 'stderr', id, text: d });
  });

  f.on('error', (e) => {
    if (e.code === 'ENOENT' && fallback && !retried) {
      retried = true;
      child = launch(fallback, null);
      return;
    }
    stderrText += String(e);
  });

  f.on('close', (code) => {
    if (retried) return;
    clearTimeout(killTimer);
    const duration = (Date.now() - startedAt) / 1000;
    const status = cancelled ? 'CANCELLED' : (result?.status || 'ERROR');
    const diffstat = git(folder, 'diff', '--stat');
    const newFiles = git(folder, 'ls-files', '--others', '--exclude-standard');
    write({ source: 'delegate', type: 'end', id, status, code, duration, diffstat, new_files: newFiles, conversation_id: conversation });

    const tok = result?.usage?.total_tokens;
    const lines = [
      `[llm-reunion] ${name} · ${family.label}${effort ? ` (${effort})` : ''} · ${status} · ${fmtDuration(duration)}${tok ? ` · ${fmtTokens(tok)} tokens` : ''}`,
      `delegation: ${id}   conversation_id: ${conversation || '-'}`,
      '',
      '--- agent answer ---',
      (result?.response || '(no answer)').trim(),
    ];
    if (deniedSteps.length) lines.push('', '--- commands denied to the agent ---', ...deniedSteps);
    if (diffstat) lines.push('', '--- git diff --stat ---', diffstat);
    if (newFiles) lines.push('', '--- new untracked files ---', newFiles);
    if (status !== 'SUCCESS' && stderrText.trim()) lines.push('', '--- stderr ---', stderrText.trim().slice(-3000));
    if (conversation) lines.push('', `To send corrections: node ${fileURLToPath(import.meta.url)} --continue ${conversation} --task "..."`);
    console.log(lines.join('\n'));
    process.exit(status === 'SUCCESS' ? 0 : 1);
  });

  return f;
}

child = launch(command, fallbackCommand);
