# How LLM Reunion Works

LLM Reunion runs entirely on your machine. A local HTTP server collects events from Claude Code and from `delegate.mjs`, serves the live views, and exposes the active delegation rules.

## Architecture

```mermaid
flowchart LR
  You["You"]
  CC["Claude Code"]
  Hooks["Hooks (hooks.json, start.mjs)"]
  Panel["Side panel (hooks/register.tsx)"]
  Server["LLM Reunion server (127.0.0.1:47900)"]
  Log["Event log (~/.llm-reunion/events.jsonl)"]
  Web["Web page (public/)"]
  Rules["Rules (config.json, local.json)"]
  Del["delegate.mjs"]
  Agy["agy (Hydrogen, Neon, Sonnet)"]
  ClaudeP["claude -p (Sonnet, Haiku, Opus)"]
  Proj["Project folder"]

  You -->|"prompt & approvals"| CC
  CC -->|"SessionStart (stdin) & HTTP hooks"| Hooks
  Hooks -->|"SessionStart event"| Log
  Hooks -->|"start if stopped"| Server
  Hooks -->|"POST /claude"| Server
  Server -->|"append events"| Log
  Log -->|"tail every 300ms"| Server
  Panel -->|"GET /info, /history, /usage, /rules & PUT /rules"| Server
  Server -->|"events, quota, rules"| Panel
  Panel -->|"system prompt rules & UI"| CC
  Panel -->|"--stop, --redo"| Del
  Web -->|"GET /history, /usage, /config & PUT /config"| Server
  Server -->|"SSE /stream & JSON"| Web
  Rules -->|"read config & folders"| Server
  Server -->|"write config.json + backup"| Rules
  Rules -->|"read config & folders"| Del
  CC -->|"Bash: task, size, folder"| Del
  Del -->|"GET /usage"| Server
  Del -->|"append task/step/answer/end/refused"| Log
  Del -->|"spawn stream-json"| Agy
  Del -->|"spawn stream-json"| ClaudeP
  Agy -->|"read, edit, test"| Proj
  ClaudeP -->|"read, edit, test"| Proj
  Del -->|"git diff --stat & ls-files"| Proj
  Del -->|"summary on stdout"| CC
  CC -->|"review diff & commit"| Proj
```

## Components

### You and Claude Code

You work in Claude Code as usual. Claude plans the work, writes task files, launches `delegate.mjs`, reviews the diff, runs tests, and commits.

- **Reads and writes**: reads and writes files in your project folder; receives active LLM Reunion rules in its system prompt on every turn.

### Hooks

Claude Code calls LLM Reunion hooks on session and tool lifecycle events.

- **Implemented by**: `hooks/hooks.json` and `start.mjs`.
- **What it does**: `SessionStart` runs `node start.mjs`, which writes a `SessionStart` event and starts `server.mjs` detached if `GET /ping` fails. All other hooks (`UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `Notification`, `SubagentStart`, `SubagentStop`, `PreCompact`, `PostCompact`, `Stop`, `StopFailure`, `SessionEnd`) send HTTP `POST` requests to `http://127.0.0.1:47900/claude` with a 2-second timeout.
- **Reads**: hook JSON payloads from Claude Code.
- **Writes**: `start.mjs` appends directly to `~/.llm-reunion/events.jsonl`; HTTP hooks post to the LLM Reunion server.

### LLM Reunion server

A local Node.js HTTP server bound only to `127.0.0.1` (default port `47900`).

- **Implemented by**: `server.mjs`, `lib/events.mjs`, `lib/rules.mjs`, `lib/config.mjs`, `lib/server-config.mjs`.
- **What it does**:
  - Accepts Claude Code hooks on `POST /claude`, converts them with `fromHook`, and appends them to the event log. On `Stop`, it also extracts Claude's last answer from the transcript when `last_assistant_message` is missing.
  - Polls `~/.llm-reunion/events.jsonl` every 300 ms, assigns sequential `seq` numbers, keeps up to 50,000 events in memory, and broadcasts new events over Server-Sent Events (`/stream`).
  - Serves `GET /ping`, `GET /info`, `GET /history`, `GET /usage`, `GET /config`, `PUT /config`, `GET /config/choice`, `GET /rules`, `PUT /rules`, and static files from `public/`.
  - Runs `agy -p /usage --print-timeout 30s` on demand (cached for 120 seconds, refreshed automatically when a delegation ends).
  - Enforces local-only `Host` (`127.0.0.1:<port>`, `localhost:<port>`) and `Origin` checks to block cross-origin writes and DNS rebinding.
- **Reads**: `~/.llm-reunion/events.jsonl`, `config.json`, `local.json`, Claude session transcript (on `Stop`), and `public/` assets.
- **Writes**: `~/.llm-reunion/events.jsonl`, `config.json` (atomically via a temp file, with a backup copy `config.bak.json`).

### Event log

A plain-text JSON Lines file shared by all LLM Reunion processes.

- **Location**: `~/.llm-reunion/events.jsonl` (or `$LLM_REUNION_HOME/events.jsonl`).
- **Implemented by**: `lib/events.mjs`.
- **What it does**: stores every Claude hook event, delegation lifecycle event (`task`, `start`, `step`, `text`, `answer`, `end`, `refused`, `stderr`, `stdout`, `raw`), and server event (`started`, `rules`, `error`), one JSON object per line with an ISO timestamp `t`. Nested strings longer than 20,000 characters are truncated.
- **Reads**: `server.mjs` tails it continuously; `delegate.mjs` reads it for `--wait`, `--stop`, `--continue`, `--redo`, and agent numbering.
- **Writes**: appended to by `server.mjs`, `delegate.mjs`, and `start.mjs`.

### Side panel

A live Claude Code UI pane beside the chat. See [Panel Reference](panel.md) for every section and button.

- **Implemented by**: `hooks/register.tsx` (types in `types/index.d.ts`).
- **What it does**:
  - Registers the `/llm-reunion` command and opens the pane on `session.start`.
  - Polls `/info` and `/history` every second, Claude usage every 30 seconds, `/rules` every 30 seconds, and `/usage` every 60 seconds.
  - Filters delegations to the current Claude Code session (including earlier IDs from before `/clear`) and summarizes other open sessions at the bottom.
  - Injects the active rules into Claude's system prompt via `prompt.compose` on every turn.
  - Runs `delegate.mjs --stop` and `--redo` from detail view buttons and cycles `thinker`, `executor`, and `delegation` via `PUT /rules`.
- **Reads**: `GET /info`, `GET /history`, `GET /usage`, `GET /rules`, and Claude Code session ID and rate limits.
- **Writes**: `PUT /rules` on rule clicks; spawns `delegate.mjs` for Stop and Redo actions.

### Web page

A browser UI at `http://127.0.0.1:47900` showing every session together, plus a configuration editor at `/config.html`.

- **Implemented by**: `public/index.html`, `public/app.js`, `public/scene.js`, `public/config.html`, `public/config.js`, `public/flow.html`.
- **What it does**:
  - `/` renders the pixel-art scene, team list across all sessions, Antigravity quota, live conversation feed, delegation detail, and raw event log.
  - `/config.html` edits `mode`, `profiles`, `engines`, and `policy`, previews engine selection via `GET /config/choice`, and saves via `PUT /config`.
- **Reads**: `GET /history`, `GET /stream` (SSE), `GET /usage`, `GET /config`, `GET /config/choice`.
- **Writes**: `PUT /config` from `/config.html`.

### Rules (`config.json` and `local.json`)

User configuration stored outside the plugin directory so updates keep your settings. See [Configuration Reference](configuration.md) for every key.

- **Location**: `~/.llm-reunion/config.json` and `~/.llm-reunion/local.json` (overridable with `LLM_REUNION_HOME`, `LLM_REUNION_CONFIG`, `LLM_REUNION_LOCAL`).
- **Implemented by**: `lib/config.mjs`, `lib/rules.mjs`, `lib/server-config.mjs`.
- **What it does**: defines profiles, engines, roles (`thinker`, `executor`), delegation mode, selection policy, and excluded or allowed folders.
- **Reads**: `server.mjs` and `delegate.mjs`.
- **Writes**: `server.mjs` writes `config.json` (and `config.bak.json`) on `PUT /config` and `PUT /rules`; `local.json` is edited by hand or by a setup assistant.

### `delegate.mjs`

The command-line runner that executes one delegation from start to finish. See [Delegation Lifecycle](delegation.md) for the full sequence, options, and exit codes.

- **Implemented by**: `delegate.mjs`, using `lib/config.mjs` and `lib/events.mjs`.
- **What it does**: validates config and folder rules, chooses the engine, spawns `agy` or `claude -p` with restricted command permissions, translates its `stream-json` output into LLM Reunion events, collects `git diff --stat` and untracked files, and prints a short summary for Claude.
- **Reads**: `config.json`, `local.json`, `~/.llm-reunion/events.jsonl`, `GET /usage`, task file or stdin, and git status in the project folder.
- **Writes**: appends delegation events to `~/.llm-reunion/events.jsonl` and prints the summary (or JSON for `--choose`, `--background`, `--wait`) to stdout.

### External agents (`agy` and `claude -p`)

Official provider CLIs launched headless by `delegate.mjs`.

- **`agy` (Antigravity CLI)**: runs `hydrogen`, `neon`, `carbon`, `orchestrator`, `opus`, and `sonnet` families with `--output-format stream-json`, `--mode <edit-mode>`, `--disable-slash-commands`, and regex command allow/deny settings.
- **`claude -p` (Claude Code headless)**: runs `claude-sonnet`, `claude-opus`, and `claude-haiku` families with `--output-format stream-json`, `--permission-mode`, `--allowedTools`, `--disallowedTools`, `--settings '{"disableAllHooks":true}'`, and optional `CLAUDE_CONFIG_DIR` from the selected profile.
- **Reads and writes**: reads and edits files in the target project folder; may run only allowed test, build, and read-only git commands. Never commits or pushes.

### Project folder

The working directory passed with `--folder` (defaults to the current directory).

- **Reads and writes**: agents read and edit project files; `delegate.mjs` runs `git rev-parse HEAD`, `git diff --stat`, and `git ls-files --others --exclude-standard`; Claude reviews the diff, runs tests, and commits.
