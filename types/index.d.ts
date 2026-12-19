export type AgentView = {
  id: string
  name: string
  family: string
  model: string
  status: string
  tool: string
  target: string
  title: string
  started: number
  ended: number
  tokens: number
  /** Compact added and removed lines: "+54 −2". Empty if none. */
  changes: string
}

export type ClaudeView = { status: string; tool: string; target: string; since: number }

/** Another Claude Code session writing to the same event log. */
export type OtherSessionView = {
  id: string
  folder: string
  status: string
  tool: string
  target: string
  last: number
  delegations: number
}

/** Active delegation rules, from GET /rules on the LLM Reunion server. */
export type RulesView = {
  thinker: string
  executor: string
  mode: string
  /** Label of the primary profile: this session's account. */
  session: string
  labels: { thinker: string; executor: string }
  engines: { id: string; label: string }[]
  modes: string[]
  policyMode: string
  /** Preferred engines per size (small, medium, large). */
  order: Record<string, string[]>
  folder: { delegable: boolean; path: string | null; note: string | null } | null
}

export type LimitView = { provider: string; window: string; remaining: number; reset: string }

export type View = {
  folder: string
  running: AgentView[]
  finished: AgentView[]
  claude: ClaudeView
  limits: LimitView[]
  others: OtherSessionView[]
  rules: RulesView | null
  now: number
}

export type UiState = {
  selected: string
  taskOpen: boolean
  answerOpen: boolean
  doneOpen: boolean
  quotaOpen: boolean
  othersOpen: boolean
  rulesOpen: boolean
  /** Delegations already opened in detail view: removed from "Waiting for you". */
  seen: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'llm-reunion': {
      view: Shaped<View>
      ui: Shaped<UiState>
    }
  }
}
