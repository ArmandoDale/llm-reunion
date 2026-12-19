---
name: delegate
description: Hands a piece of coding work to an external agent (Gemini Hydrogen/Neon through the Antigravity CLI `agy`, or Claude Sonnet in headless mode) with LLM Reunion's delegate.mjs, follows it in the LLM Reunion panel and reviews the result. Use it when the user asks to delegate or to have Gemini, Hydrogen or Neon write the code, and for every well-defined coding task when the LLM Reunion rules in the system prompt say "Mode: automatic".
---

# Delegating code

You (this session) design the work, write the task, review and decide. The agent executes.
The final review is always yours: nothing is done until you have read it.

## The rules in force

They are in the system prompt ("LLM Reunion: delegation rules in force…"), together with the path of
`delegate.mjs`. You can also read them with `curl -s "http://127.0.0.1:47900/rules?folder=<folder>"`.
The user changes them at any time from the panel (click on thinks, runs, delegation) or from
`http://127.0.0.1:47900/config.html`: read them again for every task.

- **Mode** `automatic`: delegate without asking and say in one line to whom and why. `ask-first`: ask first.
  `on-request`: only when the user asks.
- **Thinker** `session`: you plan. An engine: have it write the plan with `--edit-mode plan`, then follow it.
- **Executor** `auto`: pass `--size` and not `--model`. A fixed engine: do not pass `--model`.
  Pass `--model` only when the user asked for a specific agent.
- **Excluded folders**: listed in `~/.llm-reunion/local.json`. `delegate.mjs` refuses them by itself
  (exit code 3, an "excluded" row in the panel). Do not work around it: copying files elsewhere,
  pasting their code into the task text or changing `--folder` counts as delegating them. They can be
  delegated only if the user sets `"delegable": true` on that folder.

## Rules that never change

- Only the official clients (`agy`, `claude`). Never `--dangerously-skip-permissions`.
- Agents do not commit, push, check out or reset: `delegate.mjs` already denies it. You commit after the review.
- Use your own accounts, within each provider's terms.

## Which engine (when the user names one)

With executor `auto`, `delegate.mjs` chooses from `--size` and the remaining quota: this table is only
for when the user names an agent, or when you redo a delegation with another one.

| Task | Model | Why |
|---|---|---|
| small and clear (one function, a fix, a test) | `hydrogen` | fast, uses little Gemini quota |
| medium or delicate (several files, a project to understand) | `neon --effort high` | more reasoning |
| Gemini quota below the threshold | `claude-sonnet` | uses the Claude subscription |
| everything exhausted | you do it, and tell the user | |

Before a long delegation check the quota: `curl -s http://127.0.0.1:47900/usage`.

## How

1. **Write the task** in a `TASK-<name>.md` file in the project folder:
   - what to do, in which files, what NOT to touch;
   - how to verify it (the test command, one command per line: compound commands are denied);
   - "use the internal tools (view_file, grep_search) to read and search, not the terminal";
   - "reply with the list of changes, briefly".
   Commit before delegating, so the agent's diff is clean.
2. **Start it** in the background:
   ```
   node <delegate.mjs> --size medium --folder <project> --file TASK-<name>.md --title "<short title>" --background
   ```
   It prints `{"id":"..."}`. Extra commands for tests: `--allow "dotnet test( .*)?;;make check"`.
3. **Wait for the end** with a background command (do not poll by hand):
   ```
   node <delegate.mjs> --wait <id> --timeout 60
   ```
   It prints status, diffstat, new files, conversation id and the agent's answer. Meanwhile the user
   sees the agent in the LLM Reunion panel.
4. **Review**: `git diff` line by line, run the tests yourself, check it touched only the expected files.
5. **Outcome**:
   - good → commit;
   - small mistakes → a fix with `--continue <conversation_id>` and a `--task` that says what to change;
   - wrong → `git checkout -- .` and `--redo <id> --model neon` (or another);
   - `BLOCKED` → usually a denied command: repeat with `--continue` and `--allow`, or run the command yourself.

## Other options

- `--stop <id>`: stops a running delegation.
- `--edit-mode plan`: the agent reads and proposes, it does not edit.
- `--no-commands`: the agent cannot run any command.
- `--profile <name>`: a Claude engine with another profile from `config.json`.
- `node <delegate.mjs> --help` for the full list.

## What to tell the user

Briefly: who worked, on what, how long it took and how many tokens, the outcome of your review, what is left.
