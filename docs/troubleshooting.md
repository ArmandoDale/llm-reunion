# Troubleshooting

Start by running `node doctor.mjs` (currently being added) in the plugin directory to check Node.js, the server, configuration files, and installed clients.

## Panel says `Rules unavailable: LLM Reunion server is stopped or needs a restart.`

- **Cause**: `GET http://127.0.0.1:47900/rules` failed or returned a non-200 status. Either `server.mjs` is not running, an older server process is running without `/rules`, or `config.json` has invalid JSON.
- **Fix**:
  1. Check `curl -s http://127.0.0.1:47900/ping` (should return `llm-reunion`) and `curl -s http://127.0.0.1:47900/rules`.
  2. If the server is stopped, start it with `node server.mjs` (or restart Claude Code so `SessionStart` runs `start.mjs`).
  3. If an older instance is still running, stop that Node process and let LLM Reunion restart it.
  4. If `/rules` returns HTTP 500, check `~/.llm-reunion/config.json` for JSON syntax errors.

## Panel is empty (`Everyone is idle.` or missing delegations)

- **Cause**:
  - No delegation has run in the current session, or finished delegations are older than 24 hours (`DONE_WINDOW`) or outside the last 20,000 events loaded on startup.
  - `delegate.mjs` was launched outside Claude Code without `--session <session_id>`, so its events have `session: null` and do not match the panel's session.
  - The server is stopped or `hooks/hooks.json` HTTP hooks cannot reach `127.0.0.1:47900`.
- **Fix**:
  1. Check `http://127.0.0.1:47900` in a browser (the web view shows all sessions, including events without a session ID).
  2. When running `delegate.mjs` manually, pass `--session <id>` or ensure `CLAUDE_CODE_SESSION_ID` is set.
  3. Verify the server is running (`curl -s http://127.0.0.1:47900/info`).

## Gemini engines are never chosen

- **Cause**:
  - `engineAvailable()` in `lib/config.mjs` did not find `agy` (on Windows it checks `%LOCALAPPDATA%\agy\bin\agy.exe` or `PATH`; elsewhere it checks `PATH`, unless `profiles.<name>.executable` is set).
  - The `Gemini Models` quota in `GET /usage` is below `policy.quotaThreshold` (default `10%`).
  - `roles.executor` is pinned to a Claude engine, or `policy.order[mode][size]` puts a Claude engine ahead of Gemini.
- **Fix**:
  1. Run `node delegate.mjs --choose --size medium` to see the exact `reason` and `skipped` list.
  2. Confirm `agy` is installed and signed in, or set `profiles.antigravity.executable` in `~/.llm-reunion/config.json`.
  3. Check `GET http://127.0.0.1:47900/usage` and `roles.executor` / `policy.order` in [Configuration Reference](configuration.md).

## A delegation is `BLOCKED`

- **Cause**: The agent ran a shell command that is not in the allowlist (or matched the denylist). In headless mode, `agy` stops on a denied command; `delegate.mjs` converts that outcome to `BLOCKED` and prints the denied command under `--- commands denied to the agent ---`. Compound commands (`&&`, `||`, `;`, pipes) and destructive git or delete commands are denied by default.
- **Fix**:
  1. Read the denied command in the `delegate.mjs` output or the panel's `Steps` section (`✗ denied: ...`).
  2. If the command is a safe test/build tool and the engine uses `agy`, resume with `--continue <conversation_id> --allow "<regex>"` (separate multiple regexes with `;;`). Note: `--allow` applies to `agy` engines only, not `claude -p`.
  3. Alternatively, run the command yourself as Claude or instruct the agent in the task file to use built-in read/search tools instead of shell commands.

## Exit code 3

- **Cause**: The `--folder` path (or one of its parent folders) is excluded in `~/.llm-reunion/local.json` (`"delegable": false` or `delegable` omitted). `delegate.mjs` refuses to start the agent and logs a `refused` event (shown as `excluded ⊘` in the panel).
- **Fix**: Do not delegate work in that folder. If the user explicitly wants to allow that specific folder or a subfolder inside it, add an entry with `"delegable": true` in `~/.llm-reunion/local.json`. The most specific (longest) matching path wins. See [Configuration Reference](configuration.md#localjson-keys).

## Port 47900 is busy

- **Cause**: Another process is already listening on `127.0.0.1:47900`. When `server.mjs` gets `EADDRINUSE`, it logs that LLM Reunion is already running and exits with code 0, so a service that is not LLM Reunion on port 47900 silently prevents LLM Reunion's server from starting.
- **Fix**:
  1. Check `curl -s http://127.0.0.1:47900/ping`. If it does not return `llm-reunion`, another program owns the port.
  2. Stop or reconfigure the other program listening on port 47900, then restart Claude Code (or run `node server.mjs`).
  3. `LLM_REUNION_PORT` changes the port for `server.mjs`, `start.mjs`, and `delegate.mjs`, but `hooks/hooks.json`, `hooks/register.tsx`, and `.claude-plugin/plugin.json` are currently bound to `127.0.0.1:47900`.

## Another session's tasks appear in the panel

- **Why this should not happen**: The panel filters `Running`, `Waiting for you`, and `Done` to delegations whose `session` field is in `mine` (the set of session IDs returned by `$.session.id()` for this terminal, including IDs from before `/clear`). `delegate.mjs` tags each task with `--session` or `CLAUDE_CODE_SESSION_ID`. Other sessions belong only in the collapsed `Other sessions` section at the bottom.
- **Cause**:
  - You are looking at the web page (`http://127.0.0.1:47900`), which intentionally displays all sessions together.
  - A delegation was started with another session's `--session` value (or with `CLAUDE_CODE_SESSION_ID` exported manually in the environment).
- **Fix**:
  1. Use the Claude Code side panel for per-session view and the web page for the global view.
  2. Check that `CLAUDE_CODE_SESSION_ID` is not hardcoded in your shell profile, and omit `--session` when invoking `delegate.mjs` from Claude Code's Bash tool.

## Quota is not shown (`Quota  unavailable`)

- **Cause**:
  - Claude limits come from `$.session.usage()` in Claude Code (polled every 30 seconds). If Claude Code does not return `rateLimits`, no Claude quota row is shown.
  - Gemini and `agy` limits come from `GET http://127.0.0.1:47900/usage`, which runs `agy -p /usage --print-timeout 30s` and caches the output for 120 seconds. If `agy` is not installed, not signed in, or timed out, `rows` is empty and `error` holds the reason.
- **Fix**:
  1. Check `curl -s http://127.0.0.1:47900/usage` and inspect the `error` field.
  2. Run `agy -p /usage` directly in a terminal to verify `agy` is installed and signed in.
  3. After signing in or fixing `agy`, wait up to 120 seconds (or restart `server.mjs`) for the cache to refresh.

## Plugin changes are not picked up

- **Cause**: Claude Code caches installed plugins by version. Editing files or pulling updates without bumping the version leaves the cached copy active.
- **Fix**:
  1. Bump `"version"` in `.claude-plugin/plugin.json`.
  2. Run `claude plugin update` (or reinstall the plugin in Claude Code).
  3. Restart Claude Code so `hooks/register.tsx` and `hooks/hooks.json` reload, and restart `server.mjs` if server code changed.
