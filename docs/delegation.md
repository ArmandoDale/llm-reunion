# Delegation Lifecycle

This page traces one delegation from your prompt to the final commit, explains how `chooseEngine` selects an engine, and lists every `delegate.mjs` option and exit code.

## Life of a delegation

```mermaid
sequenceDiagram
  actor User
  participant Claude as Claude Code
  participant Panel as LLM Reunion panel
  participant Server as LLM Reunion server
  participant Del as delegate.mjs
  participant Agent as External agent
  participant Proj as Project folder

  Note over Panel,Server: Every 30s panel calls GET /rules?folder=cwd
  User->>Claude: Enter coding request
  Panel->>Claude: Inject active rules in system prompt (prompt.compose)
  Claude->>Proj: Write TASK-name.md

  Claude->>Del: Run --size medium --folder repo --file TASK.md --background
  Del->>Del: Read & validate config.json
  opt roles.executor is "auto"
    Del->>Server: GET /usage
    Server-->>Del: Quota rows
    Del->>Del: chooseEngine() picks engine & effort
  end
  Del->>Del: Check local.json folderRule()
  alt Folder excluded
    Del->>Server: Append refused to events.jsonl (server tails)
    Del-->>Claude: Exit code 3
    Server-->>Panel: Show "excluded" row
  else Folder allowed
    Del->>Del: Spawn detached delegate.mjs with generated id
    Del-->>Claude: Print {"id":"..."} and exit 0
  end

  Claude->>Del: Run --wait <id> --timeout 60 (background)
  Del->>Server: Detached runner appends task to events.jsonl (server tails)
  Del->>Agent: Spawn agy or claude -p (stream-json)
  loop While agent works
    Agent->>Proj: Read, edit, run allowed commands
    Agent-->>Del: stream-json step updates
    Del->>Server: Append step & text to events.jsonl (server tails)
    Server-->>Panel: Show live agent & tool in Running
  end
  opt User stops delegation
    User->>Panel: Click Stop (or Claude runs --stop <id>)
    Panel->>Del: Run --stop <id> --session <id>
    Del->>Agent: Kill process tree
    Del->>Server: Append end (CANCELLED) to events.jsonl (server tails)
  end
  Agent-->>Del: Final result event
  Del->>Proj: git diff --stat & git ls-files --others
  Del->>Server: Append answer & end to events.jsonl (server tails)
  Server-->>Panel: Move delegation to Waiting for you
  Del-->>Claude: --wait prints JSON outcome & exits (0 or 1)

  Claude->>Proj: Review git diff and run tests
  alt Small fixes needed
    Claude->>Del: Run --continue <conversation_id> --task "fixes"
    Del->>Agent: Resume same conversation, folder, model
  else Wrong approach
    Claude->>Proj: git checkout -- .
    Claude->>Del: Run --redo <id> --model <other>
    Del->>Agent: Re-run original task with new model
  else Review passed
    Claude->>Proj: git commit
    Claude-->>User: Report who worked, duration, tokens, outcome
  end
```

When you click **Stop** or **Redo with** in the [panel detail view](panel.md#detail-view), the panel runs `delegate.mjs --stop <id> --session <session>` or `delegate.mjs --redo <id> --model <model> --background --session <session>`.

## How `chooseEngine` picks an engine

`delegate.mjs` picks an engine in two stages: first it checks whether `--model` or a fixed `roles.executor` is set; if the result is `auto`, it calls `chooseEngine` in `lib/config.mjs`.

```mermaid
flowchart TD
  Start["Start selection"] --> HasModel{"--model passed?"}
  HasModel -->|Yes, specific model| UseDirect["Use requested model family"]
  HasModel -->|Yes, auto| RunAuto["Run chooseEngine()"]
  HasModel -->|No| CheckRole{"roles.executor in config"}
  CheckRole -->|Fixed engine id| UseFixed["Use fixed engine & its profile"]
  CheckRole -->|auto| DefaultSize["Default --size to medium if omitted"]
  DefaultSize --> RunAuto

  RunAuto --> Lookup["Read policy.order[mode][size]"]
  Lookup --> Next{"Next engine id in list?"}
  Next -->|No| NoneLeft["No engine left (exit 2, Claude does it)"]
  Next -->|Yes| Defined{"Defined in cfg.engines?"}
  Defined -->|No| Skip["Skip engine, record reason"]
  Defined -->|Yes| Installed{"engineAvailable(engine)?"}
  Installed -->|No, agy not found| Skip
  Installed -->|Yes| HasQuota{"engine.quota is null?"}
  HasQuota -->|Yes| Pick["Pick engine with policy.effort[mode]"]
  HasQuota -->|No| QuotaKnown{"/usage has rows for engine.quota?"}
  QuotaKnown -->|No| Pick
  QuotaKnown -->|Yes| Above{"min(remaining) >= policy.quotaThreshold?"}
  Above -->|Yes| Pick
  Above -->|No| Skip
  Skip --> Next
```

Notes on `chooseEngine`:

- `engineAvailable` returns `true` for all `claude-code` profiles. For `agy` profiles it checks that `profile.executable` (or the default `agy` binary) exists on disk or in `PATH`.
- When `engine.quota` matches multiple rows (for example 5-hour and weekly limits), `chooseEngine` uses the lowest remaining percentage (`Math.min`) and compares it against `policy.quotaThreshold`.
- If the LLM Reunion server is unreachable or `/usage` returns no rows for that group, `chooseEngine` assumes the engine is available so delegation still works offline or without quota data.
- `policy.effort[mode]` is applied only when `chooseEngine` runs (and `--effort` was not passed). When `roles.executor` is pinned to a specific engine, `delegate.mjs` uses that family's default effort (`medium` for effort-capable `agy` models) unless `--effort` is passed.

## `delegate.mjs` options

Run `node delegate.mjs --help` for the built-in summary.

| Option | Meaning | Default |
|---|---|---|
| `--model <name>` | Model family (`hydrogen`, `neon`, `carbon`, `orchestrator`, `opus`, `sonnet`, `claude-sonnet`, `claude-opus`, `claude-haiku`) or `auto`. | `roles.executor` from `config.json` (or previous family with `--continue`) |
| `--effort <level>` | Reasoning effort (`low`, `medium`, `high`, `xhigh`). Only for `agy` models that support effort; `carbon`, `opus`, and `sonnet` allow up to `high`. | `policy.effort[mode]` when chosen by `auto`, otherwise `medium` (or `null` if unsupported) |
| `--profile <name>` | Profile key of type `claude-code` in `config.json`. Only valid with Claude models. | Primary `claude-code` profile (or engine profile when chosen by config) |
| `--size <size>` | Task size: `small`, `medium`, `large`. Required with `--model auto` or `--choose`. | `medium` when `--model` is omitted and `roles.executor` is `auto` |
| `--mode <mode>` | Policy mode override: `saver`, `balanced`, `max`. | `mode` in `config.json` (`balanced`) |
| `--choose` | Print the `chooseEngine` result as JSON (using `--size` and optional `--mode`) and exit without running an agent. | `false` |
| `--folder <path>` | Working folder for the agent. Checked against `local.json`. | Current working directory (or original folder with `--continue` / `--redo`) |
| `--file <path>` | Path to a file containing the task prompt (for example `TASK-name.md`). | None |
| `--task <text>` | Task prompt as an inline string (alternative to `--file`). If neither `--file` nor `--task` is set and stdin is piped (not `--background`), `delegate.mjs` reads stdin. | None |
| `--title <text>` | Short title shown in the panel and web view. | First non-empty line of the task (without leading `#`, max 80 chars), or `redo: <original title>` |
| `--name <name>` | Agent display name. | `<FamilyLabel>-<N>` (incremented per family across logged tasks; preserved by `--continue`) |
| `--edit-mode <mode>` | `accept-edits` (agent can edit files) or `plan` (read-only planning mode). | `accept-edits` (or original mode with `--redo`) |
| `--timeout <minutes>` | Maximum runtime in minutes. For normal runs the process is killed after `timeout + 1` minute. | `30` for runs; `60` for `--wait` |
| `--continue <conversation_id>` | Resume a previous agent conversation to send corrections. Reuses agent name, model, folder, effort, and profile unless overridden. | None |
| `--redo <id>` | Re-run a previous delegation's original task text with another `--model` (required with `--redo`). Ignores `--continue`. | None |
| `--stop <id>` | Kill a running delegation's process tree and write a `CANCELLED` `end` event. | None |
| `--wait <id>` | Poll `~/.llm-reunion/events.jsonl` every 5 seconds until the delegation ends, then print a JSON summary (`id`, `status`, `duration`, `diffstat`, `new_files`, `conversation_id`, `answer`). | None |
| `--background` | Spawn a detached `delegate.mjs` process, print `{"id":"..."}`, and exit immediately. | `false` |
| `--session <id>` | Claude Code session ID stored on the event so the right panel displays it. | `CLAUDE_CODE_SESSION_ID` environment variable |
| `--allow <regexes>` | Extra command regexes allowed for `agy` agents, separated by `;;` (for example `"dotnet test( .*)?;;make check"`). Ignored by `claude -p` engines. | None |
| `--no-commands` | Forbid all shell commands: the agent can only read and edit files. | `false` |
| `-h`, `--help` | Print usage text and exit. | `false` |

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success: delegation finished with `SUCCESS`, or `--help`, `--choose`, `--background` launch, or `--stop` (stopped or already finished) succeeded. |
| `1` | Delegation finished with a status other than `SUCCESS` (`ERROR`, `BLOCKED`, or `CANCELLED`), in foreground mode or from `--wait`. |
| `2` | Usage or configuration error: invalid arguments, invalid `config.json` or unreadable `local.json`, missing folder or task, unknown profile or delegation ID, unconfigured profile `configDir`, or `auto` found no eligible engine. |
| `3` | Target folder is excluded from delegation in `local.json`. A `refused` event is written to the event log. |
| `4` | `--wait` timed out while the delegation is still running. |
