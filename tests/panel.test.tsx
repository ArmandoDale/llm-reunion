// The panel shows only its own session and summarizes the others in one row.
// Run with: claude plugin test <plugin folder>
import { expect, test } from 'claude-code/testing'
import type { SessionUsage } from 'claude-code'

const MINE = 'my-session'
const OTHER = 'other-session'

const PANE = {
  plugin: 'llm-reunion',
  component: 'Pane',
  requestId: 'llm-reunion',
  props: {
    title: 'LLM Reunion',
    isFocused: false,
    bodyColumns: 70,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const RULES = {
  thinker: 'session',
  executor: 'auto',
  mode: 'automatic',
  session: 'Claude personal',
  labels: { thinker: 'this session', executor: 'automatic' },
  engines: [{ id: 'neon', label: 'Neon (Google AI Pro)' }],
  modes: ['automatic', 'ask-first', 'on-request'],
  policyMode: 'balanced',
  order: { small: ['neon'], medium: ['neon'], large: ['neon'] },
  folder: { delegable: false, path: 'C:\\Excluded', note: null },
}

function eventLog(): string {
  const t = new Date().toISOString()
  const events = [
    { source: 'claude', type: 'UserPromptSubmit', session: MINE, cwd: 'C:\\projects\\llm-reunion' },
    { source: 'claude', type: 'PreToolUse', session: MINE, tool: 'Read', input: { file_path: 'C:\\x\\config.php' } },
    { source: 'claude', type: 'PreToolUse', session: OTHER, cwd: 'C:\\projects\\other', tool: 'Bash', input: { command: 'npm test' } },
    { source: 'delegate', type: 'task', id: 'd1', session: MINE, agent: 'Hydrogen-18', family: 'hydrogen', title: 'my finished task' },
    {
      source: 'delegate', type: 'end', id: 'd1', status: 'SUCCESS',
      diffstat: ' a.php | 3 +\n 4 files changed, 54 insertions(+), 2 deletions(-)',
    },
    { source: 'delegate', type: 'task', id: 'd2', session: MINE, agent: 'Neon-1', family: 'neon', title: 'my running task' },
    { source: 'delegate', type: 'task', id: 'd3', session: OTHER, agent: 'Neon-2', family: 'neon', title: 'another session task' },
    { source: 'delegate', type: 'refused', session: MINE, folder: 'C:\\Excluded\\x', reason: 'excluded folder', title: 'refused task' },
  ]
  return JSON.stringify(events.map((e, i) => ({ t, seq: i + 1, ...e })))
}

/** A session usage answer with only the rate limits the panel reads. */
function usage(rateLimits: { kind: string; percentUsed: number }[]) {
  return { startedAt: 0, context: {}, rateLimits } as unknown as SessionUsage
}

/** Fake server: /info, /history, and /rules. */
function fakeServer(history: string) {
  return (_: unknown, e: { url: string }) => {
    if (e.url.includes('/info')) return { value: { ok: true, status: 200, headers: {}, text: JSON.stringify({ started: 's1', seq: 8 }) } }
    if (e.url.includes('/history')) {
      const after = Number(new URL(e.url).searchParams.get('after') || 0)
      return { value: { ok: true, status: 200, headers: {}, text: after ? '[]' : history } }
    }
    if (e.url.includes('/rules')) return { value: { ok: true, status: 200, headers: {}, text: JSON.stringify(RULES) } }
    return { value: { ok: false, status: 503, headers: {}, text: '' } }
  }
}

test('shows own session and summarizes others', async ($, on) => {
  const history = eventLog()
  on('command.register', () => ({ value: { command: 'llm-reunion' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: MINE }))
  on('session.usage', () => ({ value: usage([{ kind: 'five_hour', percentUsed: 10 }]) }))
  on('http.fetch', fakeServer(history))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base', scope: 'shared' }] }))

  await $.session.start({ cwd: 'C:\\projects\\llm-reunion', surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect(await ui.find({ type: 'Text', text: /my finished task/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /\+54 −2/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /my running task/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /\[◉o◉\]|\[◔o◔\]/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /reading config\.php/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /Other sessions/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /1 working/ })).toBeTruthy()
    // The other session's delegations and activity do not appear in our panel.
    expect(await ui.find({ type: 'Text', text: /another session task/ })).toBeFalsy()
    expect(await ui.find({ type: 'Text', text: /npm test/ })).toBeFalsy()
    // Rules: thinker, mode, excluded folder; the refused delegation waits at the top.
    expect(await ui.find({ type: 'Text', text: /Claude personal/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /automatic/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /excluded from delegation/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /refused task/ })).toBeTruthy()
    await ui.unmount()
  }
})

test('rules enter the system prompt', async ($, on) => {
  on('command.register', () => ({ value: { command: 'llm-reunion' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: MINE }))
  on('session.usage', () => ({ value: usage([]) }))
  on('http.fetch', fakeServer('[]'))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base', scope: 'shared' }] }))
  on('clock.every', () => new Promise(() => {}))

  await $.session.start({ cwd: 'C:\\Excluded\\x', surface: 'terminal', isInteractive: true })
  const { sections } = await $.prompt.compose({
    model: 'claude-opus-5-5',
    promptModel: 'claude-opus-5-5',
    surfaces: ['terminal'],
    tools: [],
    outputStyle: null,
    traits: [],
  })
  const rules = sections.find((x) => x.id === 'llm-reunion:rules')
  expect(rules?.text).toContain('Mode: automatic')
  expect(rules?.text).toContain('EXCLUDED')
})
