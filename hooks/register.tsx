// LLM Reunion in the CLI: a side panel next to the chat showing the agents Claude delegates to.
// Events come from the local LLM Reunion server (GET /history), which reads the log written by
// delegate.mjs and Claude Code HTTP hooks. Limits come from Claude Code and LLM Reunion.
//
// Each panel shows only its own session: Claude events carry `session` (hook session_id),
// delegations carry it from delegate.mjs (CLAUDE_CODE_SESSION_ID).
// Other sessions appear in a summary row at the bottom. The web page shows the global view.
import { atom, read, update } from 'claude-code'
import type { Register, EngineInterface, RenderChildren } from 'claude-code'

import type { AgentView, ClaudeView, LimitView, OtherSessionView, RulesView, UiState, View } from '../types'

const PANE = 'llm-reunion'
const SERVER = 'http://127.0.0.1:47900'
const USAGE = `${SERVER}/usage`
const RULES = `${SERVER}/rules`
const RULES_INTERVAL = 30_000
/** On first read, the most recent events are enough: delegations older than a day are not shown. */
const INITIAL_READ = 20_000

/** A finished delegation stays in "Waiting for you" for this long if unopened. */
const WAITING_WINDOW = 3 * 60 * 60_000
/** Finished delegations older than this also leave "Done". */
const DONE_WINDOW = 24 * 60 * 60_000
/** Another session with no events for this long is no longer considered open. */
const OTHERS_WINDOW = 30 * 60_000
/** Another session marked working but silent for this long missed Stop: count it idle. */
const WORK_SILENCE = 10 * 60_000
const CLAUDE_USAGE_INTERVAL = 30_000
const MAX_DELEGATION_STEPS = 300
const MAX_SEEN = 300
const MAX_DONE = 12
/** Below this threshold the compact quota also shows when it resets. */
const QUOTA_THRESHOLD = 50

const EMPTY: View = {
  folder: '',
  running: [],
  finished: [],
  claude: { status: 'idle', tool: '', target: '', since: 0 },
  limits: [],
  others: [],
  rules: null,
  now: 0,
}
const view = atom({ plugin: 'llm-reunion', key: 'view' } as const, EMPTY, { shape: 'view-1' })

const INITIAL_UI: UiState = {
  selected: '',
  taskOpen: false,
  answerOpen: false,
  doneOpen: false,
  quotaOpen: false,
  othersOpen: false,
  rulesOpen: false,
  seen: [],
}
const ui = atom({ plugin: 'llm-reunion', key: 'ui' } as const, INITIAL_UI, { shape: 'ui-1' })

const YELLOW = '#ffcd75'
const GREEN = '#a7f070'
const RED = '#ef4f5f'
const GRAY = '#94b0c2'

const COLORS: Record<string, string> = {
  claude: '#ef7d57',
  hydrogen: '#73eff7',
  neon: '#ff5fd2',
  carbon: GRAY,
  orchestrator: YELLOW,
  opus: '#f4a261',
  'claude-opus': '#f4a261',
  sonnet: '#e9c46a',
  'claude-sonnet': '#e9c46a',
  sub: YELLOW,
  you: GREEN,
}
const colorOf = (f: string) => COLORS[f] ?? '#41a6f6'

const PREFIXES: Record<string, string> = {
  hydrogen: 'H',
  neon: 'N',
  carbon: 'C',
  orchestrator: 'OR',
  sonnet: 'CS',
  'claude-sonnet': 'CS',
  opus: 'CO',
  'claude-opus': 'CO',
  'claude-haiku': 'CH',
}

const STATUS_INFO: Record<string, { text: string; col?: string; dim?: boolean }> = {
  working: { text: 'working', col: GREEN },
  done: { text: 'done ✓', col: GRAY, dim: true },
  error: { text: 'error ✗', col: RED },
  blocked: { text: 'blocked ✗', col: YELLOW },
  cancelled: { text: 'stopped', col: RED },
  excluded: { text: 'excluded ⊘', col: YELLOW },
}

/** Icon and color for a finished delegation in compact rows. */
const OUTCOME: Record<string, { icon: string; col: string; word: string }> = {
  done: { icon: '✓', col: GREEN, word: '' },
  error: { icon: '✗', col: RED, word: 'error' },
  blocked: { icon: '✗', col: YELLOW, word: 'blocked' },
  cancelled: { icon: '–', col: RED, word: 'stopped' },
  excluded: { icon: '⊘', col: YELLOW, word: 'excluded folder' },
}

const REDO_OPTIONS = [
  { label: 'Hydrogen', model: 'hydrogen' },
  { label: 'Neon', model: 'neon' },
  { label: 'Sonnet·agy', model: 'sonnet' },
  { label: 'Claude Sonnet', model: 'claude-sonnet' },
] as const

const READ_TOOLS = new Set(['read_file', 'view_file', 'Read'])
const EDIT_TOOLS = new Set([
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write_file',
  'write_to_file',
  'Edit',
  'Write',
])
const RUN_TOOLS = new Set(['run_command', 'Bash'])
const SEARCH_TOOLS = new Set(['grep_search', 'find_by_name', 'Grep', 'Glob'])
const FOLDER_TOOLS = new Set(['list_dir'])

// ---- Module state (resets on reload) ---------------------------------------------------------
type DelegationStep = {
  t: number
  icon: '←' | '▸' | '✓' | '✗'
  text: string
  duration?: number
  error: boolean
}

type Delegation = Omit<AgentView, 'changes'> & {
  session: string
  /** Why it went to that engine: size and selection reason. */
  why: string
  text: string
  folder: string
  steps: DelegationStep[]
  answer: string
  diffstat: string
  newFiles: string[]
}

/** Another session: its Claude state, folder, and last seen event. */
type OtherSession = { id: string; folder: string; last: number; ended: boolean; c: ClaudeView }

/** Last event sequence read from /history and the server start id it belongs to. */
let lastSeq = 0
let serverStarted = ''
let delegateScript = ''
const delegations = new Map<string, Delegation>()
/** IDs of this session: after /clear the id changes, earlier delegations stay ours. */
const mine = new Set<string>()
let myId = ''
let myFolder = ''
const others = new Map<string, OtherSession>()
const claude: ClaudeView = { status: 'idle', tool: '', target: '', since: 0 }
let claudeLimits: LimitView[] = []
let agyLimits: LimitView[] = []
let lastClaudeUsage = 0
let rules: RulesView | null = null
let myCwd = ''

// ---- Formatting helpers ----------------------------------------------------------------------
const short = (s: unknown, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  if (n <= 1) return t.slice(0, Math.max(0, n))
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

const baseName = (p: unknown) => {
  const s = String(p ?? '').replace(/[\\/]+$/, '')
  return s.split(/[\\/]/).pop() ?? ''
}

const lastTwoParts = (p: string) => {
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts.slice(-2).join('/')
}

const fmt = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  return h
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${m}:${String(r).padStart(2, '0')}`
}

const fmtHHMM = (t: number) => {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const fmtTok = (n: number) => {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M'
  if (n >= 10_000) return Math.round(n / 1000) + 'k'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
  return String(n)
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function fmtReset(iso: string, now: number): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const today = new Date(now)
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate()
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return sameDay ? `↻ ${hhmm}` : `↻ ${DAYS[d.getDay()] ?? ''} ${hhmm}`
}

function agentTag(name: string, family: string): string {
  if (family === 'sub') return 'SA'
  const pref = PREFIXES[family] ?? (name.replace(/[^a-zA-Z]/g, '')[0]?.toUpperCase() || 'A')
  const num = name.match(/(\d+)$/)?.[1]
  return `${pref}${num ?? '1'}`
}

function shortModel(m: string, family = ''): string {
  if (!m) return ''
  const s = m.trim()
  if (/^subagent$/i.test(s)) return 'sub'
  const g = s.match(/^gemini-[\d.]+-([a-z]+)(?:-(low|medium|high))?/i)
  if (g) {
    const fam = g[1]![0]!.toUpperCase() + g[1]!.slice(1).toLowerCase()
    const lvl = g[2] ? (g[2].toLowerCase() === 'medium' ? 'med' : g[2].toLowerCase()) : ''
    return lvl ? `${fam} ${lvl}` : fam
  }
  const c = s.match(/claude-(opus|sonnet|haiku)/i)
  if (c) {
    const name = c[1]![0]!.toUpperCase() + c[1]!.slice(1).toLowerCase()
    if (family === 'claude-sonnet' || family === 'claude-opus') return `Claude ${name}`
    return name
  }
  return short(s, 14)
}

function extractTarget(tool: string, params: Record<string, unknown> | undefined): string {
  if (!params || typeof params !== 'object') return ''
  if (RUN_TOOLS.has(tool)) {
    const cmd = params.CommandLine ?? params.command ?? params.cmd
    if (cmd) return String(cmd)
  }
  if (READ_TOOLS.has(tool) || EDIT_TOOLS.has(tool)) {
    const file =
      params.file_path ??
      params.path ??
      params.Path ??
      params.TargetFile ??
      params.AbsolutePath ??
      params.FilePath ??
      params.target_file ??
      params.file
    if (file) return baseName(file)
    for (const v of Object.values(params)) {
      if (typeof v === 'string' && v.trim()) return baseName(v)
    }
    return ''
  }
  if (SEARCH_TOOLS.has(tool) || FOLDER_TOOLS.has(tool)) return ''
  for (const v of Object.values(params)) {
    if (typeof v === 'string' && v.trim()) return baseName(v)
  }
  return ''
}

function describeAction(tool: string, target: string, maxTarget = 26): string {
  if (!tool) return 'thinking'
  if (READ_TOOLS.has(tool)) return target ? `reading ${short(target, maxTarget)}` : 'reading'
  if (EDIT_TOOLS.has(tool)) return target ? `editing ${short(target, maxTarget)}` : 'editing'
  if (RUN_TOOLS.has(tool)) return target ? `running ${short(target, maxTarget)}` : 'running'
  if (SEARCH_TOOLS.has(tool)) return 'searching'
  if (FOLDER_TOOLS.has(tool)) return 'listing folder'
  if (tool === 'DELEGATE') return 'delegating'
  return target ? `${tool} ${short(target, maxTarget)}` : tool
}

function wrapLines(text: string, maxCol: number): string[] {
  const width = Math.max(16, maxCol)
  const out: string[] = []
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    if (raw.length <= width) {
      out.push(raw)
      continue
    }
    let rest = raw
    while (rest.length > width) {
      let cut = rest.lastIndexOf(' ', width)
      if (cut < Math.floor(width * 0.4)) cut = width
      out.push(rest.slice(0, cut).trimEnd())
      rest = rest.slice(cut).trimStart()
    }
    if (rest) out.push(rest)
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out
}

/** "4 files changed, 54 insertions(+), 2 deletions(-)" → "+54 −2". */
function shortChanges(diffstat: string): string {
  const last = (diffstat.split('\n').pop() ?? '').trim()
  const plus = last.match(/(\d+) insertions?\(\+\)/)?.[1]
  const minus = last.match(/(\d+) deletions?\(-\)/)?.[1]
  return [plus ? `+${plus}` : '', minus ? `−${minus}` : ''].filter(Boolean).join(' ')
}

// ---- Single-line faces -----------------------------------------------------------------------
const ROBOT = new Set(['hydrogen', 'neon', 'carbon', 'orchestrator', 'opus', 'sonnet'])

/** Single-line face: [◉o◉] for agy robots, (◉o◉) for Claude and subagents. Blinks while working. */
function smallFace(family: string, status: string, blink: boolean): string {
  const face: Record<string, string> = {
    working: blink ? '◔o◔' : '◉o◉',
    done: '^‿^',
    error: 'x~x',
    blocked: '>_<',
    cancelled: '-.-',
  }
  const f = face[status] ?? '·-·'
  return ROBOT.has(family) ? `[${f}]` : `(${f})`
}

// ---- Reading event log and limits ------------------------------------------------------------
function addStep(
  d: Delegation,
  t: number,
  icon: DelegationStep['icon'],
  text: string,
  error = false,
  duration?: number,
) {
  d.steps.push({ t, icon, text, duration, error })
  if (d.steps.length > MAX_DELEGATION_STEPS) d.steps = d.steps.slice(-MAX_DELEGATION_STEPS)
}

function newDelegation(id: string, t: number, ev: Record<string, any>): Delegation {
  const d: Delegation = {
    id,
    session: String(ev.session ?? ''),
    why: [ev.size ? `size ${ev.size}` : '', ev.choice?.reason ? String(ev.choice.reason) : '']
      .filter(Boolean)
      .join(' · '),
    name: String(ev.agent ?? 'agent'),
    family: String(ev.family ?? 'other'),
    model: String(ev.model ?? ''),
    status: 'working',
    tool: '',
    target: '',
    title: String(ev.title ?? ''),
    started: t,
    ended: 0,
    tokens: 0,
    text: String(ev.text ?? ev.title ?? ''),
    folder: String(ev.folder ?? ev.cwd ?? ''),
    steps: [],
    answer: '',
    diffstat: '',
    newFiles: [],
  }
  delegations.set(id, d)
  return d
}

function applyDelegation(ev: Record<string, any>, t: number) {
  if (ev.type === 'refused') {
    // A delegation that delegate.mjs refused to start: the folder is excluded.
    const d = newDelegation(`ref:${t}:${String(ev.folder ?? '')}`, t, {
      session: ev.session,
      agent: 'LLM Reunion',
      family: 'llm-reunion',
      title: ev.title || `delegation in ${baseName(ev.folder)}`,
      text: ev.title || '',
      folder: ev.folder,
    })
    d.status = 'excluded'
    d.ended = t
    d.answer = String(ev.reason ?? 'folder excluded from delegation')
    addStep(d, t, '✗', 'not started: excluded folder', true)
    return
  }
  if (ev.type === 'task') {
    const d = newDelegation(String(ev.id), t, ev)
    addStep(d, t, '←', short(ev.title || ev.text, 50))
    return
  }
  const d = delegations.get(String(ev.id))
  if (!d) return
  switch (ev.type) {
    case 'step':
      if (ev.kind === 'tool') {
        const tool = String(ev.tool ?? '')
        if (ev.status === 'ACTIVE') {
          d.tool = tool
          d.target = extractTarget(tool, ev.params)
        } else {
          d.tool = ''
          d.target = ''
          const duration = typeof ev.duration === 'number' ? ev.duration : undefined
          const err = ev.error ? String(ev.error) : ''
          const denied = Boolean(err && /permission|denied|not allowed|forbidden/i.test(err))
          if (denied) {
            const cmd = ev.params
              ? String(
                  ev.params.CommandLine ??
                    ev.params.command ??
                    ev.params.cmd ??
                    extractTarget(tool, ev.params),
                )
              : tool
            addStep(d, t, '✗', `denied: ${short(cmd || tool, 44)}`, true, duration)
          } else {
            const action = describeAction(tool, extractTarget(tool, ev.params), 32)
            if (ev.status === 'ERROR' || err) {
              addStep(d, t, '✗', `${action}${err ? ' · ' + short(err, 32) : ''}`, true, duration)
            } else {
              addStep(d, t, '▸', action, false, duration)
            }
          }
        }
      }
      if (ev.usage?.total_tokens && d.status === 'working') d.tokens += ev.usage.total_tokens
      break
    case 'answer': {
      if (ev.usage?.total_tokens) d.tokens = ev.usage.total_tokens
      const answerText = ev.text ?? ev.answer
      if (typeof answerText === 'string' && answerText) d.answer = answerText
      break
    }
    case 'end': {
      d.ended = t
      d.tool = ''
      d.target = ''
      d.status =
        ev.status === 'SUCCESS'
          ? 'done'
          : ev.status === 'CANCELLED'
            ? 'cancelled'
            : ev.status === 'BLOCKED'
              ? 'blocked'
              : 'error'
      if (ev.diffstat) d.diffstat = String(ev.diffstat)
      if (Array.isArray(ev.new_files)) {
        d.newFiles = ev.new_files.map((x: unknown) => String(x)).filter(Boolean)
      } else if (typeof ev.new_files === 'string' && ev.new_files.trim()) {
        d.newFiles = ev.new_files
          .split('\n')
          .map((s: string) => s.trim())
          .filter(Boolean)
      }
      if (!d.answer && typeof ev.answer === 'string' && ev.answer) d.answer = ev.answer
      if (!d.folder && typeof ev.folder === 'string' && ev.folder) d.folder = ev.folder
      const diff = (String(ev.diffstat ?? '').split('\n').pop() ?? '').trim()
      if (d.status === 'done') {
        addStep(d, t, '✓', diff ? `done · ${diff}` : 'done')
      } else {
        const lbl = STATUS_INFO[d.status]?.text.replace(/\s*[✓✗]$/, '') ?? String(ev.status ?? 'error')
        addStep(d, t, '✗', `${lbl}${diff ? ' · ' + diff : ''}`, true)
      }
      break
    }
  }
}

/** Updates a Claude state (ours or another session's) from hook events. */
function applyClaude(c: ClaudeView, ev: Record<string, any>, t: number) {
  switch (ev.type) {
    case 'UserPromptSubmit':
      c.status = 'thinking'
      c.since = t
      c.tool = ''
      c.target = ''
      break
    case 'PreToolUse': {
      const rawTool = String(ev.tool ?? '')
      const isDelegate = /delegate\.mjs/.test(String(ev.input?.command ?? ''))
      c.status = 'working'
      c.tool = isDelegate ? 'DELEGATE' : rawTool.replace(/^mcp__[^_]+__/, '')
      c.target = isDelegate ? '' : extractTarget(rawTool, ev.input)
      if (!c.since) c.since = t
      break
    }
    case 'PostToolUse':
    case 'PostToolUseFailure':
      if (c.status === 'working' || c.status === 'permission') {
        c.status = 'thinking'
        c.tool = ''
        c.target = ''
      }
      break
    case 'PermissionRequest':
      c.status = 'permission'
      break
    case 'Stop':
    case 'SessionEnd':
      c.status = 'idle'
      c.tool = ''
      c.target = ''
      c.since = 0
      break
  }
}

function apply(ev: Record<string, any>) {
  const t = Date.parse(ev.t) || Date.now()
  if (ev.source === 'delegate') {
    applyDelegation(ev, t)
    return
  }
  if (ev.source !== 'claude') return
  const s = String(ev.session ?? '')

  // Subagents get their own row inside the session that spawned them.
  const sub = ev.agent_id ? delegations.get('sub:' + ev.agent_id) : undefined
  if (ev.type === 'SubagentStart') {
    const name = `${String(ev.agent ?? 'sub').slice(0, 8)}-${String(ev.agent_id ?? '').slice(0, 3)}`
    const d = newDelegation('sub:' + ev.agent_id, t, {
      session: s,
      agent: name,
      family: 'sub',
      model: 'subagent',
      title: ev.agent ?? 'subagent',
      text: ev.description ?? ev.prompt ?? ev.agent ?? 'Claude subagent',
    })
    addStep(d, t, '←', 'Claude subagent')
    return
  }
  if (ev.type === 'SubagentStop') {
    if (sub) {
      sub.status = 'done'
      sub.ended = t
      sub.tool = ''
      sub.target = ''
      addStep(sub, t, '✓', 'done')
    }
    return
  }
  if (sub && (ev.type === 'PreToolUse' || ev.type === 'PostToolUse' || ev.type === 'PostToolUseFailure')) {
    const tool = String(ev.tool ?? '')
    sub.tool = ev.type === 'PreToolUse' ? tool : ''
    sub.target = ev.type === 'PreToolUse' ? extractTarget(tool, ev.input) : ''
    return
  }

  if (mine.has(s)) {
    applyClaude(claude, ev, t)
    return
  }
  if (!s) return
  let o = others.get(s)
  if (!o) {
    o = { id: s, folder: '', last: t, ended: false, c: { status: 'idle', tool: '', target: '', since: 0 } }
    others.set(s, o)
  }
  o.last = t
  if (ev.cwd) o.folder = baseName(ev.cwd)
  if (ev.type === 'SessionEnd') o.ended = true
  if (ev.type === 'SessionStart') o.ended = false
  applyClaude(o.c, ev, t)
}

/** Resets local state when the server restarts and event sequence numbers start over. */
function resetState() {
  lastSeq = 0
  delegations.clear()
  others.clear()
  claude.status = 'idle'
  claude.tool = ''
  claude.target = ''
  claude.since = 0
}

async function readEvents($: EngineInterface) {
  try {
    const info = await $.http.fetch(`${SERVER}/info`)
    if (!info.ok) return
    const { started } = JSON.parse(info.text) as { started: string }
    if (started !== serverStarted) {
      resetState()
      serverStarted = started
    }
    const max = lastSeq === 0 ? INITIAL_READ : 5000
    const r = await $.http.fetch(`${SERVER}/history?after=${lastSeq}&max=${max}`)
    if (!r.ok) return
    const events = JSON.parse(r.text) as Record<string, any>[]
    for (const ev of events) {
      if (typeof ev.seq === 'number' && ev.seq > lastSeq) lastSeq = ev.seq
      try {
        apply(ev)
      } catch {
        /* unreadable event */
      }
    }
  } catch {
    /* server stopped: retry next tick */
  }
}

/** Reads the current session id: after /clear it changes, so add the new one to ours. */
async function refreshSession($: EngineInterface) {
  try {
    const id = await $.session.id()
    if (id && id !== myId) {
      myId = id
      mine.add(id)
      others.delete(id)
      claude.status = 'idle'
      claude.tool = ''
      claude.target = ''
      claude.since = 0
    }
  } catch {
    /* without an id the panel only shows other sessions */
  }
}

async function readClaudeLimits($: EngineInterface) {
  try {
    const { rateLimits } = await $.session.usage()
    const list = Array.isArray(rateLimits) ? rateLimits : []
    const out: LimitView[] = []
    for (const [kind, win] of [
      ['five_hour', '5h'],
      ['seven_day', '7d'],
    ] as const) {
      const r = list.find((x) => x.kind === kind)
      if (r && Number.isFinite(r.percentUsed)) {
        out.push({
          provider: 'Claude',
          window: win,
          remaining: Math.max(0, Math.min(100, Math.round(100 - r.percentUsed))),
          reset: r.resetsAt ?? '',
        })
      }
    }
    claudeLimits = out
  } catch {
    claudeLimits = []
  }
}

const PROVIDER_ORDER = ['Claude', 'Gemini', 'agy']

async function readAgyLimits($: EngineInterface) {
  try {
    const r = await $.http.fetch(USAGE)
    if (!r.ok) {
      agyLimits = []
      return
    }
    const u = JSON.parse(r.text) as {
      rows?: { group: string; item: string; remaining: number; reset: string | null }[]
    }
    const out: LimitView[] = []
    for (const x of u.rows ?? []) {
      if (!Number.isFinite(x.remaining)) continue
      const provider =
        x.group === 'Gemini Models' ? 'Gemini' : x.group === 'Claude and GPT models' ? 'agy' : x.group
      const win =
        x.item === 'Five Hour Limit Remaining' ? '5h' : x.item === 'Weekly Limit Remaining' ? '7d' : x.item
      out.push({
        provider,
        window: win,
        remaining: Math.max(0, Math.min(100, Math.round(x.remaining))),
        reset: x.reset ?? '',
      })
    }
    agyLimits = out
  } catch {
    agyLimits = []
  }
}

async function readRules($: EngineInterface) {
  try {
    const r = await $.http.fetch(`${RULES}?folder=${encodeURIComponent(myCwd)}`)
    rules = r.ok ? (JSON.parse(r.text) as RulesView) : null
  } catch {
    rules = null
  }
}

/** Cycles thinker, executor, or mode to the next option and saves it to the server config. */
async function cycleRule($: EngineInterface, field: 'thinker' | 'executor' | 'mode') {
  if (!rules) return
  const ids = rules.engines.map((e) => e.id)
  const list = field === 'thinker' ? ['session', ...ids] : field === 'executor' ? ['auto', ...ids] : rules.modes
  const current = rules[field]
  const nextVal = list[(list.indexOf(current) + 1) % list.length] ?? list[0]
  try {
    const r = await $.http.fetch(RULES, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ [field]: nextVal }),
    })
    if (!r.ok) {
      void $.ui.toast(`LLM Reunion: not saved (${short(r.text, 60)})`)
      return
    }
  } catch {
    void $.ui.toast('LLM Reunion: server unreachable')
    return
  }
  await readRules($)
  await update($, view, () => snapshot())
  if (rules) {
    const updated = field === 'mode' ? rules.mode : rules.labels[field]
    void $.ui.toast(`LLM Reunion: ${field} → ${updated}`)
  }
}

/** Text injected into Claude's system prompt on every turn: active rules, always up to date. */
function rulesText(r: RulesView): string {
  const modeDesc: Record<string, string> = {
    automatic:
      'delegate well-defined coding tasks on your own without asking, and note in one line who got each task and why',
    'ask-first': 'ask the user before delegating, proposing the engine and reason',
    'on-request': 'delegate only when the user explicitly asks',
  }
  const lines = [
    'LLM Reunion: active delegation rules (can change at any time, re-read before each task).',
    `- Mode: ${r.mode}: ${modeDesc[r.mode] ?? r.mode}.`,
    r.thinker === 'session'
      ? '- Thinker: this session (you plan and review).'
      : `- Thinker: ${r.labels.thinker}. Have it plan with delegate.mjs --edit-mode plan, follow its plan, and review the result yourself.`,
    r.executor === 'auto'
      ? '- Executor: automatic: pass --size small|medium|large to delegate.mjs and do not pass --model.'
      : `- Executor: ${r.labels.executor}, pinned: do not pass --model to delegate.mjs.`,
  ]
  if (r.folder) {
    lines.push(
      r.folder.delegable
        ? '- This session working folder can be delegated.'
        : `- This session working folder is EXCLUDED from delegation (${r.folder.path}): do not delegate anything in it, neither its code nor its data.`,
    )
  }
  lines.push(
    `- To delegate, follow the llm-reunion:delegate skill. The script is: node "${delegateScript}". It refuses excluded folders on its own.`,
  )
  return lines.join('\n')
}

const toView = (d: Delegation): AgentView => ({
  id: d.id,
  name: d.name,
  family: d.family,
  model: d.model,
  status: d.status,
  tool: d.tool,
  target: d.target,
  title: d.title,
  started: d.started,
  ended: d.ended,
  tokens: d.tokens,
  changes: shortChanges(d.diffstat),
})

const timestampOf = (d: { ended: number; started: number }) => d.ended || d.started

function snapshot(): View {
  const now = Date.now()
  const all = [...delegations.values()]
  const isMine = (d: Delegation) => mine.has(d.session)

  const running = all.filter((d) => isMine(d) && d.status === 'working').sort((a, b) => a.started - b.started)
  const finished = all
    .filter((d) => isMine(d) && d.status !== 'working' && now - timestampOf(d) <= DONE_WINDOW)
    .sort((a, b) => timestampOf(b) - timestampOf(a))
    .slice(0, 40)

  // Other sessions: those with recent events or delegations still running.
  const activePer = new Map<string, number>()
  const delegationFolder = new Map<string, string>()
  for (const d of all) {
    if (d.status !== 'working' || !d.session || mine.has(d.session)) continue
    activePer.set(d.session, (activePer.get(d.session) ?? 0) + 1)
    if (d.folder) delegationFolder.set(d.session, baseName(d.folder))
  }
  const ids = new Set<string>(activePer.keys())
  for (const o of others.values()) {
    if (!o.ended && !mine.has(o.id) && now - o.last <= OTHERS_WINDOW) ids.add(o.id)
  }
  const otherViews: OtherSessionView[] = [...ids].map((id) => {
    const o = others.get(id)
    const silent = !o || now - o.last > WORK_SILENCE
    return {
      id,
      folder: o?.folder || delegationFolder.get(id) || id.slice(0, 8),
      status: !o || silent ? 'idle' : o.c.status,
      tool: o?.c.tool ?? '',
      target: o?.c.target ?? '',
      last: o?.last ?? 0,
      delegations: activePer.get(id) ?? 0,
    }
  })
  otherViews.sort((x, y) => y.last - x.last)

  const limits = [...claudeLimits, ...agyLimits].sort(
    (a, b) =>
      PROVIDER_ORDER.indexOf(a.provider) - PROVIDER_ORDER.indexOf(b.provider) ||
      a.window.localeCompare(b.window),
  )

  return {
    folder: myFolder,
    running: running.map(toView),
    finished: finished.map(toView),
    claude: { ...claude },
    limits,
    others: otherViews,
    rules,
    now,
  }
}

// ---- delegate.mjs actions --------------------------------------------------------------------
async function runAction($: EngineInterface, args: string[], okTitle: string) {
  try {
    const withSession = myId ? [...args, '--session', myId] : args
    const res = await $.process.run(['node', delegateScript, ...withSession], { timeoutMs: 15000 })
    if (res.exitCode === 0) {
      const out = short(res.stdout, 80)
      void $.ui.toast(out ? `${okTitle}: ${out}` : `${okTitle}: OK`)
    } else {
      const err = String(res.stderr ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
      void $.ui.toast(err || `${okTitle}: error (exit ${res.exitCode})`)
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    void $.ui.toast(short(msg, 80) || `${okTitle}: error`)
  }
}

// ---- Plugin registration ---------------------------------------------------------------------
export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'llm-reunion', description: 'Opens the LLM Reunion panel: agents, steps, quota and details' })
    void $.ui.open({ id: PANE, title: 'LLM Reunion' })
    myCwd = e.cwd
    delegateScript = `${$.plugin.root}/delegate.mjs`
    myFolder = baseName(e.cwd)
    await refreshSession($)
    await readEvents($)
    lastClaudeUsage = Date.now()
    await update($, view, () => snapshot())
    void Promise.all([readClaudeLimits($), readAgyLimits($), readRules($)]).then(() => update($, view, () => snapshot()))
    $.clock.every(1000, async () => {
      await refreshSession($)
      await readEvents($)
      const now = Date.now()
      if (now - lastClaudeUsage >= CLAUDE_USAGE_INTERVAL) {
        lastClaudeUsage = now
        await readClaudeLimits($)
      }
      await update($, view, () => snapshot())
    })
    $.clock.every(60_000, async () => {
      await readAgyLimits($)
    })
    $.clock.every(RULES_INTERVAL, async () => {
      await readRules($)
    })
    return next(e)
  })

  // Delegation rules go into the system prompt so Claude always sees the latest settings.
  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    if (!rules) return r
    return { sections: [...r.sections, { id: 'llm-reunion:rules', text: rulesText(rules), scope: 'session' as const }] }
  })

  on('command.run', { command: 'llm-reunion' }, async ($) => {
    await $.ui.open({ id: PANE, title: 'LLM Reunion' })
    return { text: `LLM Reunion panel opened. All sessions are visible at ${SERVER}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const v = await read($, view)
    const u = await read($, ui)
    const now = v.now || Date.now()
    const blink = Math.floor(now / 1000) % 2 === 0
    const width = Math.max(30, (e.viewport?.columns ?? 56) - 3)
    const screenRows = e.viewport?.rows ?? 30

    const section = (title: string) => (
      <Text wrap="truncate-end">
        <Text color={YELLOW} bold>{title}</Text>
        {width > title.length + 1 ? <Text dimColor> {'─'.repeat(width - title.length - 1)}</Text> : null}
      </Text>
    )

    const bar = (remaining: number) => {
      const n = 12
      const filled = Math.round((Math.max(0, Math.min(100, remaining)) / 100) * n)
      return (
        <Text>
          <Text color={quotaColor(remaining)}>{'━'.repeat(filled)}</Text>
          <Text dimColor>{'─'.repeat(n - filled)}</Text>
        </Text>
      )
    }

    const openDetail = (id: string) => {
      void update($, ui, (s) => ({
        ...s,
        selected: id,
        taskOpen: false,
        answerOpen: false,
        seen: s.seen.includes(id) ? s.seen : [...s.seen, id].slice(-MAX_SEEN),
      }))
    }

    // ---- DETAIL VIEW -------------------------------------------------------------------------
    if (u.selected) {
      const d = delegations.get(u.selected)
      const closeDetail = () => {
        void update($, ui, (s) => ({ ...s, selected: '', taskOpen: false, answerOpen: false }))
      }

      if (!d) {
        return (
          <Box flexDirection="column" paddingLeft={1}>
            <Box flexDirection="row">
              <Button key="back" onPress={closeDetail}>← Back</Button>
            </Box>
            <Box marginTop={1}>
              <Text dimColor>Delegation not found in memory.</Text>
            </Box>
          </Box>
        )
      }

      const tag = agentTag(d.name, d.family)
      const mod = shortModel(d.model, d.family)
      const st = STATUS_INFO[d.status] ?? { text: d.status, col: GRAY }
      const durStr = fmt((d.ended || now) - d.started)
      const shortFolder = d.folder ? lastTwoParts(d.folder) : ''
      const when = d.ended ? ` · finished at ${fmtHHMM(d.ended)}` : ''
      const meta = `Duration ${durStr}${when} · ${fmtTok(d.tokens)} tokens${shortFolder ? ' · ' + shortFolder : ''}`

      const allTaskLines = wrapLines(d.text || d.title || '—', width)
      const longTask = allTaskLines.length > 6
      const taskLines = u.taskOpen || !longTask ? allTaskLines : allTaskLines.slice(0, 6)

      const allAnswerLines = d.answer ? wrapLines(d.answer, width) : []
      const longAnswer = allAnswerLines.length > 12
      const answerLines = u.answerOpen || !longAnswer ? allAnswerLines : allAnswerLines.slice(0, 12)

      const diffLines = d.diffstat
        ? d.diffstat
            .split('\n')
            .map((r) => r.trimEnd())
            .filter((r) => r.trim().length > 0)
        : []
      const hasChanges = diffLines.length > 0 || d.newFiles.length > 0
      const hasActions = !d.id.startsWith('sub:') && d.status !== 'excluded'

      const fixedRows =
        2 +
        (d.why ? 1 : 0) +
        (2 + taskLines.length + (longTask ? 1 : 0)) +
        2 +
        (2 + Math.max(1, answerLines.length) + (longAnswer ? 1 : 0)) +
        (hasChanges ? 2 + diffLines.length + d.newFiles.length : 0) +
        (hasActions ? 2 + (d.status === 'working' ? 3 : 2) : 0) +
        1
      const maxSteps = Math.max(4, screenRows - fixedRows)
      const visibleSteps = d.steps.length > maxSteps ? d.steps.slice(-maxSteps) : d.steps

      return (
        <Box flexDirection="column" paddingLeft={1}>
          <Box flexDirection="row">
            <Button key="back" onPress={closeDetail}>← Back</Button>
            <Text wrap="truncate-end">
              <Text> </Text>
              <Text color={colorOf(d.family)} bold>{tag}</Text>
              {mod ? <Text dimColor> {mod}</Text> : null}
              <Text>  </Text>
              <Text color={st.col} dimColor={Boolean(st.dim)}>{st.text}</Text>
            </Text>
          </Box>
          <Text dimColor wrap="truncate-middle">{meta}</Text>
          {d.why ? (
            <Text wrap="truncate-end">
              <Text dimColor>Why: </Text>
              <Text>{d.why}</Text>
            </Text>
          ) : null}

          <Box flexDirection="column" marginTop={1}>
            {section('Task')}
            {taskLines.map((r) => (
              <Text wrap="truncate-end">{r || ' '}</Text>
            ))}
            {longTask ? (
              <Button
                key="toggle-task"
                plain
                onPress={() => {
                  void update($, ui, (s) => ({ ...s, taskOpen: !s.taskOpen }))
                }}
              >
                <Text color={YELLOW}>{u.taskOpen ? '▾ show less' : '▸ show all'}</Text>
              </Button>
            ) : null}
          </Box>

          <Box flexDirection="column" marginTop={1}>
            {section(`Steps (${d.steps.length})`)}
            {visibleSteps.length === 0 ? <Text dimColor>No steps recorded.</Text> : null}
            {visibleSteps.map((p) => {
              const delta = ('+' + fmt(Math.max(0, p.t - d.started))).padEnd(6)
              const dur = p.duration !== undefined ? `  ${p.duration.toFixed(1)}s` : ''
              const iconCol = p.icon === '✓' ? GREEN : p.icon === '✗' ? RED : p.icon === '←' ? YELLOW : undefined
              const textCol = p.icon === '✗' || p.error ? RED : p.icon === '✓' ? GREEN : undefined
              const maxText = Math.max(8, width - delta.length - 4 - dur.length)
              return (
                <Text wrap="truncate-end">
                  <Text dimColor>{delta} </Text>
                  <Text color={iconCol} dimColor={!iconCol}>{p.icon}</Text>
                  <Text color={textCol}> {short(p.text, maxText)}</Text>
                  {dur ? <Text color={textCol} dimColor={!textCol}>{dur}</Text> : null}
                </Text>
              )
            })}
          </Box>

          <Box flexDirection="column" marginTop={1}>
            {section('Answer')}
            {!d.answer ? (
              <Text dimColor>{d.status === 'working' ? 'still working…' : 'No answer.'}</Text>
            ) : (
              answerLines.map((r) => (
                <Text wrap="truncate-end">{r || ' '}</Text>
              ))
            )}
            {longAnswer ? (
              <Button
                key="toggle-answer"
                plain
                onPress={() => {
                  void update($, ui, (s) => ({ ...s, answerOpen: !s.answerOpen }))
                }}
              >
                <Text color={YELLOW}>{u.answerOpen ? '▾ show less' : '▸ show all'}</Text>
              </Button>
            ) : null}
          </Box>

          {hasChanges ? (
            <Box flexDirection="column" marginTop={1}>
              {section('Changes')}
              {diffLines.map((r) => (
                <Text wrap="truncate-end">{r}</Text>
              ))}
              {d.newFiles.map((f) => (
                <Text color={GREEN} wrap="truncate-end">+ {f}</Text>
              ))}
            </Box>
          ) : null}

          {hasActions ? (
            <Box flexDirection="column" marginTop={1}>
              {section('Actions')}
              {d.status === 'working' ? (
                <Box flexDirection="row">
                  <Button
                    key="act-stop"
                    onPress={() => {
                      void runAction($, ['--stop', d.id], `Stopped ${tag}`)
                    }}
                  >
                    Stop
                  </Button>
                </Box>
              ) : null}
              <Box flexDirection="row">
                <Text dimColor>Redo with: </Text>
                {REDO_OPTIONS.slice(0, 2).flatMap((opt, idx) => [
                  idx > 0 ? <Text> </Text> : null,
                  <Button
                    key={`act-redo-${opt.model}`}
                    onPress={() => {
                      void runAction(
                        $,
                        ['--redo', d.id, '--model', opt.model, '--background'],
                        `Redone with ${opt.label}`,
                      )
                    }}
                  >
                    {opt.label}
                  </Button>,
                ])}
              </Box>
              <Box flexDirection="row">
                {REDO_OPTIONS.slice(2).flatMap((opt, idx) => [
                  idx > 0 ? <Text> </Text> : null,
                  <Button
                    key={`act-redo-${opt.model}`}
                    onPress={() => {
                      void runAction(
                        $,
                        ['--redo', d.id, '--model', opt.model, '--background'],
                        `Redone with ${opt.label}`,
                      )
                    }}
                  >
                    {opt.label}
                  </Button>,
                ])}
              </Box>
            </Box>
          ) : null}
        </Box>
      )
    }

    // ---- MAIN VIEW ---------------------------------------------------------------------------
    // Waiting for you · Running · Done · Quota · Other sessions. Empty sections are hidden.
    const claudeActive = v.claude.status === 'working' || v.claude.status === 'thinking'
    const claudePermission = v.claude.status === 'permission'
    const seen = new Set(u.seen)
    const waiting = v.finished.filter((a) => !seen.has(a.id) && now - timestampOf(a) <= WAITING_WINDOW)
    const done = v.finished.filter((a) => !waiting.includes(a))

    /** One row: truncated text on the left, short info on the right. */
    const row = (left: RenderChildren, right?: RenderChildren) => (
      <Box flexDirection="row" justifyContent="space-between">
        <Text wrap="truncate-end">{left}</Text>
        {right ? <Text> {right}</Text> : null}
      </Box>
    )

    const finishedRow = (a: AgentView, right: RenderChildren) => {
      const out = OUTCOME[a.status] ?? { icon: '?', col: GRAY, word: a.status }
      return (
        <Button key={`fin-${a.id}`} plain onPress={() => openDetail(a.id)}>
          {row(
            <Text>
              <Text color={out.col}>{out.icon} </Text>
              <Text color={colorOf(a.family)} bold>{agentTag(a.name, a.family)}</Text>
              <Text> {a.title || '—'}</Text>
            </Text>,
            right,
          )}
        </Button>
      )
    }

    // Compact quota: lowest remaining value between 5h and 7d per provider.
    const byProvider = new Map<string, LimitView>()
    for (const l of v.limits) {
      const prev = byProvider.get(l.provider)
      if (!prev || l.remaining < prev.remaining) byProvider.set(l.provider, l)
    }
    const compactQuota = [...byProvider.values()]
    const labelWidth = v.limits.reduce((m, l) => Math.max(m, `${l.provider} ${l.window}`.length), 0)

    const othersWorking = v.others.filter((a) => a.status !== 'idle' || a.delegations > 0).length
    const othersIdle = v.others.length - othersWorking
    const othersSummary = [
      othersWorking ? `${othersWorking} working` : '',
      othersIdle ? `${othersIdle} idle` : '',
    ]
      .filter(Boolean)
      .join(', ')

    const rulesLegend = (r: RulesView) => {
      const names = new Map(r.engines.map((e) => [e.id, e.label]))
      const lines: RenderChildren[] = []
      if (r.folder && !r.folder.delegable) {
        lines.push(
          <Text dimColor wrap="truncate-middle">
            {'  '}rule: {r.folder.path}
            {r.folder.note ? ` (${r.folder.note})` : ''}
          </Text>,
        )
      }
      if (r.executor === 'auto') {
        for (const size of ['small', 'medium', 'large']) {
          const list = (r.order[size] ?? []).map((id) => names.get(id) ?? id)
          lines.push(
            <Text wrap="truncate-end">
              <Text dimColor>{'  '}{size.padEnd(8)}→ </Text>
              <Text>{list.join(' › ') || '—'}</Text>
            </Text>,
          )
        }
        lines.push(<Text dimColor wrap="truncate-end">{'  '}mode {r.policyMode}: first with quota above threshold</Text>)
      } else {
        lines.push(<Text dimColor wrap="truncate-end">{'  '}every task goes to {r.labels.executor} (pinned)</Text>)
      }
      lines.push(
        <Text dimColor wrap="truncate-end">
          {'  '}automatic: delegates and tells you · ask-first: asks first · on-request: only if asked
        </Text>,
      )
      lines.push(<Text dimColor wrap="truncate-end">{'  '}click thinks, runs or delegation to change them</Text>)
      return lines
    }

    const nothingToDo = !claudeActive && !claudePermission && v.running.length === 0 && waiting.length === 0

    return (
      <Box flexDirection="column" paddingLeft={1}>
        {/* Header */}
        {row(
          <Text>
            <Text color={COLORS.claude} bold>LLM REUNION</Text>
            {v.folder ? <Text dimColor> · {v.folder}</Text> : null}
          </Text>,
          <Text dimColor>{fmtHHMM(now)}</Text>,
        )}

        {/* Rules: who thinks, who runs, when to delegate. One click cycles each value. */}
        {v.rules ? (
          <Box flexDirection="column" marginTop={1}>
            <Box flexDirection="row" flexWrap="wrap">
              <Button key="cycle-thinker" plain onPress={() => void cycleRule($, 'thinker')}>
                <Text>
                  <Text dimColor>thinks </Text>
                  <Text bold>{v.rules.thinker === 'session' ? v.rules.session : v.rules.labels.thinker}</Text>
                </Text>
              </Button>
              <Text dimColor> · </Text>
              <Button key="cycle-executor" plain onPress={() => void cycleRule($, 'executor')}>
                <Text>
                  <Text dimColor>runs </Text>
                  <Text bold>{v.rules.labels.executor}</Text>
                </Text>
              </Button>
              <Text dimColor> · </Text>
              <Button key="cycle-mode" plain onPress={() => void cycleRule($, 'mode')}>
                <Text>
                  <Text dimColor>delegation </Text>
                  <Text bold color={v.rules.mode === 'automatic' ? GREEN : YELLOW}>{v.rules.mode}</Text>
                </Text>
              </Button>
            </Box>
            <Button
              key="toggle-rules"
              plain
              onPress={() => {
                void update($, ui, (s) => ({ ...s, rulesOpen: !s.rulesOpen }))
              }}
            >
              <Text wrap="truncate-end">
                {!v.rules.folder || v.rules.folder.delegable ? (
                  <Text color={GREEN}>✓ this folder can be delegated</Text>
                ) : (
                  <Text color={YELLOW} bold>⊘ this folder is excluded from delegation</Text>
                )}
                <Text dimColor>  {u.rulesOpen ? '▾' : '▸'} who does what</Text>
              </Text>
            </Button>
            {u.rulesOpen ? <Box flexDirection="column">{rulesLegend(v.rules)}</Box> : null}
          </Box>
        ) : (
          <Text dimColor>Rules unavailable: LLM Reunion server is stopped or needs a restart.</Text>
        )}

        {nothingToDo ? (
          <Box marginTop={1}>
            <Text dimColor>Everyone is idle.</Text>
          </Box>
        ) : null}

        {/* Waiting for you */}
        {claudePermission || waiting.length > 0 ? (
          <Box flexDirection="column" marginTop={1}>
            {section('Waiting for you')}
            {claudePermission ? (
              <Text color={YELLOW} wrap="truncate-end">
                <Text bold>! </Text>Claude is waiting for your OK
              </Text>
            ) : null}
            {waiting.map((a) =>
              finishedRow(
                a,
                a.status === 'done' ? (
                  <Text color={GREEN}>{a.changes || 'no changes'}</Text>
                ) : (
                  <Text color={OUTCOME[a.status]?.col}>{OUTCOME[a.status]?.word || a.status}</Text>
                ),
              ),
            )}
          </Box>
        ) : null}

        {/* Running */}
        {claudeActive || v.running.length > 0 ? (
          <Box flexDirection="column" marginTop={1}>
            {section('Running')}
            {claudeActive
              ? row(
                  <Text>
                    <Text color={COLORS.claude}>{smallFace('claude', 'working', blink)} </Text>
                    <Text color={COLORS.claude} bold>Claude</Text>
                    <Text> {describeAction(v.claude.tool, v.claude.target, 40)}</Text>
                  </Text>,
                  v.claude.since ? <Text dimColor>for {fmt(now - v.claude.since)}</Text> : null,
                )
              : null}
            {v.running.map((a) => (
              <Button key={`run-${a.id}`} plain onPress={() => openDetail(a.id)}>
                <Box flexDirection="column">
                  {row(
                    <Text>
                      <Text color={colorOf(a.family)}>{smallFace(a.family, a.status, blink)} </Text>
                      <Text color={colorOf(a.family)} bold>{agentTag(a.name, a.family)}</Text>
                      <Text> {a.title || '—'}</Text>
                    </Text>,
                    <Text color={GREEN}>for {fmt(now - a.started)}</Text>,
                  )}
                  {a.tool ? (
                    <Text dimColor wrap="truncate-end">
                      {'      ▸ '}
                      {describeAction(a.tool, a.target, Math.max(10, width - 8))}
                    </Text>
                  ) : null}
                </Box>
              </Button>
            ))}
          </Box>
        ) : null}

        {/* Done (already seen or older than 3 hours) */}
        {done.length > 0 ? (
          <Box flexDirection="column" marginTop={1}>
            <Button
              key="toggle-done"
              plain
              onPress={() => {
                void update($, ui, (s) => ({ ...s, doneOpen: !s.doneOpen }))
              }}
            >
              <Text color={YELLOW} bold>
                {u.doneOpen ? '▾' : '▸'} Done ({done.length})
              </Text>
            </Button>
            {u.doneOpen
              ? done.slice(0, MAX_DONE).map((a) => finishedRow(a, <Text dimColor>{fmtHHMM(timestampOf(a))}</Text>))
              : null}
          </Box>
        ) : null}

        {/* Quota */}
        <Box flexDirection="column" marginTop={1}>
          <Button
            key="toggle-quota"
            plain
            onPress={() => {
              void update($, ui, (s) => ({ ...s, quotaOpen: !s.quotaOpen }))
            }}
          >
            <Text wrap="truncate-end">
              <Text color={YELLOW} bold>{u.quotaOpen ? '▾' : '▸'} Quota</Text>
              {compactQuota.length === 0 ? <Text dimColor>  unavailable</Text> : null}
              {compactQuota.map((l, i) => {
                const reset = l.remaining < QUOTA_THRESHOLD ? fmtReset(l.reset, now) : ''
                return (
                  <Text>
                    <Text dimColor>{i === 0 ? '  ' : ' · '}</Text>
                    <Text>{l.provider} </Text>
                    <Text color={quotaColor(l.remaining)} bold={l.remaining < QUOTA_THRESHOLD}>{l.remaining}%</Text>
                    {reset ? <Text dimColor> {reset}</Text> : null}
                  </Text>
                )
              })}
            </Text>
          </Button>
          {u.quotaOpen
            ? v.limits.map((l) => {
                const resetStr = fmtReset(l.reset, now)
                return (
                  <Text wrap="truncate-end">
                    <Text>{'  '}{`${l.provider} ${l.window}`.padEnd(labelWidth)} </Text>
                    {bar(l.remaining)}
                    <Text> {String(l.remaining).padStart(3)}%</Text>
                    {resetStr ? <Text dimColor> {resetStr}</Text> : null}
                  </Text>
                )
              })
            : null}
          {u.quotaOpen && byProvider.has('agy') ? (
            <Text dimColor wrap="truncate-end">  agy = Claude and GPT models inside Antigravity</Text>
          ) : null}
        </Box>

        {/* Other sessions */}
        {v.others.length > 0 ? (
          <Box flexDirection="column" marginTop={1}>
            <Button
              key="toggle-others"
              plain
              onPress={() => {
                void update($, ui, (s) => ({ ...s, othersOpen: !s.othersOpen }))
              }}
            >
              <Text wrap="truncate-end">
                <Text dimColor>{u.othersOpen ? '▾' : '▸'} Other sessions: </Text>
                <Text color={othersWorking ? GREEN : undefined} dimColor={!othersWorking}>{othersSummary}</Text>
              </Text>
            </Button>
            {u.othersOpen
              ? v.others.map((a) => {
                  const working = a.status !== 'idle' || a.delegations > 0
                  const what =
                    a.status === 'permission'
                      ? 'waiting for OK'
                      : a.status === 'idle'
                        ? 'idle'
                        : `Claude ${describeAction(a.tool, a.target, 24)}`
                  const del = a.delegations ? ` · ${a.delegations} ${a.delegations === 1 ? 'delegation' : 'delegations'}` : ''
                  return row(
                    <Text>
                      <Text color={working ? GREEN : undefined} dimColor={!working}>{working ? '  ● ' : '  ○ '}</Text>
                      <Text bold>{a.folder}</Text>
                      <Text dimColor> {what}{del}</Text>
                    </Text>,
                    a.last ? <Text dimColor>{fmtHHMM(a.last)}</Text> : null,
                  )
                })
              : null}
          </Box>
        ) : null}
      </Box>
    )
  })
}

function quotaColor(remaining: number): string {
  return remaining < 20 ? RED : remaining < QUOTA_THRESHOLD ? YELLOW : GREEN
}
