# LLM Reunion

*Claude conducts, the other models play.*

**Let Claude Code plan and review, and let other agents write the code.**
LLM Reunion is a Claude Code plugin that delegates well-defined coding tasks to external agents —
Gemini (Hydrogen, Neon) through the Antigravity CLI `agy`, or Claude Sonnet in
headless mode — and shows everything live in a panel next to the chat.

<!-- screenshot: docs/panel.png -->

## What you get

- **A panel beside the chat**: what is waiting for you, what is running, what is done, quota left,
  other Claude sessions. Each terminal sees only its own session.
- **`delegate.mjs`**: one command to hand a task to an agent, wait for it, continue it, redo it with
  another model or stop it. Agents edit files but cannot commit, push, reset or delete.
- **Rules you can change at any time**: when to delegate (`automatic`, `ask-first`, `on-request`),
  who thinks, who runs the code, which folders must never be delegated. Claude reads them on every turn.
- **A local web page** (`http://127.0.0.1:47900`) with every session, every agent and every step.

## Requirements

- [Claude Code](https://claude.com/claude-code) with plugin support
- Node.js 24 or newer
- Optional: the Antigravity CLI `agy`, signed in, for the Gemini engines. Without it LLM Reunion uses Claude engines only.

Developed and used on Windows 11; macOS and Linux should work but are less tested.

## Install

In Claude Code:

```
/plugin marketplace add ArmandoDale/llm-reunion
/plugin install llm-reunion@llm-reunion
```

Restart Claude Code. The local server starts by itself with the first session; the panel opens beside the chat
(or type `/llm-reunion`).

## Configure it in two minutes

Ask Claude to run the guided setup:

```
/llm-reunion:setup
```

Claude asks at most five questions (which accounts, budget, when to delegate, folders that must never be
delegated), writes `~/.llm-reunion/config.json` and `~/.llm-reunion/local.json`, validates them and shows which engine each
task size goes to. Run it again whenever your needs change.

Something not working? `/llm-reunion:doctor` checks Node, the data folder, the config, the server and the clients,
and fixes what it can. Ready-made configs are in [`presets/`](presets/); the schema is
[`config.schema.json`](config.schema.json).

## How delegation works

1. Claude writes the task in a `TASK-<name>.md` file and runs
   `node delegate.mjs --size medium --folder <project> --file TASK-<name>.md --background`.
2. `delegate.mjs` picks the engine from the task size, the policy and the quota left, and starts the agent.
3. The panel shows the agent at work; `delegate.mjs --wait <id>` returns when it is done.
4. Claude reviews the diff, runs the tests and commits — or sends corrections with `--continue`.

Run `node delegate.mjs --help` for every option.

## Rules and configuration

Everything lives in `~/.llm-reunion/` (move it with `LLM_REUNION_HOME`), outside the plugin, so updates keep it.

| What | Where | Values |
|---|---|---|
| When Claude delegates | `delegation.mode` in `config.json` | `automatic` (default), `ask-first`, `on-request` |
| Who thinks | `roles.thinker` | `session` (the tool you are using, default) or an engine id |
| Who runs the code | `roles.executor` | `auto` (by size and quota) or an engine id |
| Engines, profiles, policy | `engines`, `profiles`, `policy` | edit them on `http://127.0.0.1:47900/config.html` |
| Folders never delegated | `local.json` | `{ "folders": [ { "path": "...", "delegable": false, "note": "..." } ] }` |

- In the panel, click **thinks**, **runs** or **delegation** to switch to the next value.
- `delegate.mjs` refuses an excluded folder by itself (exit code 3). The most specific rule wins: a subfolder
  with `"delegable": true` can be delegated inside an excluded one.
- More Claude accounts: add a profile of type `claude-code` with its own `configDir`.

## Privacy

- LLM Reunion runs only on your computer: the server listens on `127.0.0.1` and sends nothing anywhere.
- The event log `~/.llm-reunion/events.jsonl` stores prompts, tool calls and agent answers **in plain text**.
  Delete it whenever you like.
- The agents themselves are the providers' clients (`agy`, `claude`): what you send them follows their terms.

## Terms of use

LLM Reunion drives the official command-line clients with **your own accounts**. Check that the way you use them
fits each provider's terms (Anthropic, Google). LLM Reunion does not share, pool or bypass accounts or limits.

## Documentation

- [How it works](docs/how-it-works.md): the architecture, with a diagram
- [The life of a delegation](docs/delegation.md): sequence, engine choice, every `delegate.mjs` option
- [Configuration](docs/configuration.md): every key, with recipes
- [The panel](docs/panel.md)
- [Troubleshooting](docs/troubleshooting.md)
- [For AI assistants](docs/for-llms.md): a compact guide for the LLM that helps you set LLM Reunion up

## Development

```
node --test
claude plugin validate .
claude plugin test .
```

The plugin module is `hooks/register.tsx`; the server is `server.mjs`; the delegation script is `delegate.mjs`.
Pull requests are welcome; the maintainer decides what gets merged.

## License

[MIT](LICENSE). The fonts in `public/fonts` (Press Start 2P, VT323) are under the
[SIL Open Font License 1.1](public/fonts/).
