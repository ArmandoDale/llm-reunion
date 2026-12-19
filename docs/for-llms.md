# LLM Reunion Guide for AI Assistants

LLM Reunion is a Claude Code plugin: Claude plans, writes tasks, reviews diffs, and commits, while external agents (`agy` for Gemini/Sonnet or `claude -p` for Claude) write code.
A local HTTP server on `127.0.0.1:47900` collects hook and delegation events into `~/.llm-reunion/events.jsonl` and serves a live side panel and web UI.
User settings live in `~/.llm-reunion/` outside the plugin folder so updates preserve them.

## File map

Plugin folder (`ROOT`):
- `.claude-plugin/plugin.json` — plugin manifest and version.
- `hooks/hooks.json` — registers `./register.tsx`, `SessionStart` (`start.mjs`), and HTTP hooks to `http://127.0.0.1:47900/claude`.
- `hooks/register.tsx` — side panel UI, `/llm-reunion` command, and `prompt.compose` rules injection.
- `start.mjs` — `SessionStart` command hook; logs start and launches `server.mjs` detached if `/ping` fails.
- `server.mjs` — local HTTP server (`127.0.0.1:47900`).
- `delegate.mjs` — CLI that runs, monitors, waits for, continues, redoes, or stops delegations.
- `lib/events.mjs` — path constants (`ROOT`, `DATA_DIR`, `EVENTS_FILE`, `PORT`, `AGY`), event logger, hook normalizer.
- `lib/config.mjs` — `DEFAULT_CONFIG`, `FAMILIES`, validation, `chooseEngine`, `folderRule`, `engineAvailable`.
- `lib/rules.mjs` — `GET /rules` payload and `PUT /rules` updater.
- `lib/server-config.mjs` — `GET /config`, `PUT /config` atomic write with backup, Origin check.
- `skills/delegate/SKILL.md` — delegation procedure for Claude.
- `public/` — web UI (`index.html`, `app.js`, `scene.js`, `config.html`, `config.js`, `flow.html`).
- `doctor.mjs` — diagnostic check script (being added).

User data folder (`~/.llm-reunion/`, override with `LLM_REUNION_HOME`):
- `config.json` (`LLM_REUNION_CONFIG`) — profiles, engines, roles, delegation mode, policy.
- `config.bak.json` — automatic backup written before server saves `config.json`.
- `local.json` (`LLM_REUNION_LOCAL`) — per-machine folder exclusion/inclusion rules (`{ "folders": [...] }`).
- `events.jsonl` — append-only JSONL event log (plain text; strings truncated at 20,000 chars).

## Commands in order

### 1. Install

Run in Claude Code:
```text
/plugin marketplace add ArmandoDale/llm-reunion
/plugin install llm-reunion@llm-reunion
```
Restart Claude Code. `start.mjs` starts `server.mjs` automatically and opens the side panel (or run `/llm-reunion`).

### 2. Configure

Run the `llm-reunion:setup` skill to guide the user through profiles, engines, delegation mode, and excluded folders.
Alternatively, edit `~/.llm-reunion/config.json` and `~/.llm-reunion/local.json`, use `http://127.0.0.1:47900/config.html` (for `mode`, `profiles`, `engines`, `policy`), or click `thinks` / `runs` / `delegation` in the panel.

### 3. Check

```bash
node doctor.mjs
curl -s http://127.0.0.1:47900/ping
curl -s http://127.0.0.1:47900/info
curl -s "http://127.0.0.1:47900/rules?folder=<project_path>"
node delegate.mjs --choose --size medium
```

### 4. Delegate

1. Commit clean state if possible; write task instructions to `TASK-<name>.md` in the project folder.
2. Start in background (do not pass `--model` unless the user requested one):
   ```bash
   node <plugin>/delegate.mjs --size medium --folder <project> --file TASK-<name>.md --title "<short title>" --background
   ```
   Returns `{"id":"..."}`. Exit code `3` means folder is excluded.
3. Wait in background (never poll manually):
   ```bash
   node <plugin>/delegate.mjs --wait <id> --timeout 60
   ```
4. Review `git diff` line by line and run tests yourself.
5. Follow up:
   - Fix small issues: `node <plugin>/delegate.mjs --continue <conversation_id> --task "<fixes>"`
   - Redo with another model: `node <plugin>/delegate.mjs --redo <id> --model neon --background`
   - Stop running task: `node <plugin>/delegate.mjs --stop <id>`
   - Commit yourself once verified.

## Mandatory rules for assistants

- Never delegate a folder excluded in `~/.llm-reunion/local.json` (or when `GET /rules?folder=...` returns `folder.delegable: false`).
- Never bypass folder exclusions by copying files elsewhere, pasting excluded code or data into a task prompt, or passing a different `--folder`.
- Use only the official clients (`agy`, `claude`).
- Never pass `--dangerously-skip-permissions`.
- External agents must not commit, push, reset, or rewrite git history. Always review diffs and commit yourself.
- Re-read active rules before each delegation; the user can change `thinker`, `executor`, or `mode` at any time.

## Reading the event log

`~/.llm-reunion/events.jsonl` has one JSON object per line. Common fields:
- `t`: ISO-8601 timestamp.
- `source`: `"claude"`, `"delegate"`, or `"llm-reunion"`.
- `type`:
  - `claude`: hook names (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `Notification`, `SubagentStart`, `SubagentStop`, `PreCompact`, `PostCompact`, `Stop`, `StopFailure`, `SessionEnd`) plus `Answer`.
  - `delegate`: `task`, `start`, `step`, `text`, `answer`, `end`, `refused`, `stderr`, `stdout`, `raw`.
  - `llm-reunion`: `started`, `rules`, `error`.
- `session`: Claude Code session ID (matches `CLAUDE_CODE_SESSION_ID`).
- `id`: delegation ID (on `delegate` events, except `refused`).

## Server JSON shapes

### `GET /info`

```json
{
  "started": "1730000000000-12345",
  "seq": 42,
  "root": "/path/to/llm-reunion",
  "dataDir": "/home/user/.llm-reunion",
  "eventsFile": "/home/user/.llm-reunion/events.jsonl"
}
```

### `GET /rules?folder=<path>`

`folder` is `null` if the `folder` query parameter is omitted.

```json
{
  "thinker": "session",
  "executor": "auto",
  "mode": "automatic",
  "session": "Claude",
  "labels": { "thinker": "this session", "executor": "automatic" },
  "engines": [{ "id": "hydrogen", "label": "Hydrogen (Antigravity)" }],
  "modes": ["automatic", "ask-first", "on-request"],
  "order": {
    "small": ["hydrogen", "neon", "sonnet-claude"],
    "medium": ["neon", "sonnet-agy", "sonnet-claude"],
    "large": ["neon", "sonnet-claude", "sonnet-agy"]
  },
  "policyMode": "balanced",
  "folder": { "delegable": true, "path": null, "note": null },
  "localError": null,
  "quota": []
}
```

### `GET /usage`

```json
{
  "rows": [
    {
      "group": "Gemini Models",
      "item": "Five Hour Limit Remaining",
      "remaining": 80,
      "reset": "2026-01-01T15:00:00Z"
    }
  ],
  "at": 1730000000000,
  "error": null
}
```

### `GET /history?after=<seq>&max=<n>`

Returns a JSON array of event objects from `events.jsonl` with `seq > after` (default `max` is `20000`, cap `50000`). Each element has the fields written to `events.jsonl` plus `"seq": <number>`:

```json
[
  {
    "t": "2026-01-01T12:00:00.000Z",
    "source": "delegate",
    "type": "task",
    "id": "d1a2b3c4",
    "pid": 12345,
    "engine": "agy",
    "agent": "Neon-1",
    "family": "neon",
    "model": "gemini-4-neon-medium",
    "effort": "medium",
    "folder": "/path/to/repo",
    "size": "medium",
    "title": "Add parser tests",
    "session": "sess-123",
    "seq": 41
  }
]
```
