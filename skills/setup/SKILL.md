---
name: setup
description: Guided setup of LLM Reunion. Interviews the user about their accounts, budget, folders that must never be delegated and when to delegate, then writes and validates ~/.llm-reunion/config.json and ~/.llm-reunion/local.json and checks the installation. Use it right after installing LLM Reunion, when the user asks to configure, reconfigure or tune LLM Reunion, or when they want to change who thinks, who runs the code, or which folders are excluded.
---

# LLM Reunion setup

You configure LLM Reunion for this user. Ask, then write, then check. Never guess an answer the user can give you.

## Where things are

- The plugin root is two folders above this skill's base directory (`<base>/../..`): it holds `doctor.mjs`,
  `delegate.mjs`, `config.schema.json`, `local.schema.json` and `presets/`.
- The user's files are in the data folder: `~/.llm-reunion/` (or `$LLM_REUNION_HOME`). Run `node <root>/doctor.mjs --json`
  first: its `data-dir`, `config` and `local` checks say where the files are and whether they exist.
- `docs/configuration.md` in the plugin root is the reference for every key.

## 1. Look before asking

Run `node <root>/doctor.mjs --json`. From it, note: whether a config already exists (then you are changing it,
not starting over: show the user what is there now), whether `agy` and `claude` are installed, whether the
server is up.

## 2. Ask (one short message, at most five questions)

Ask only what changes the config, with the recommended answer first:

1. **Accounts.** Which do you want LLM Reunion to use: Claude only; Claude and Gemini through the Antigravity CLI
   (`agy`, needs a Google AI plan); a second Claude account as well? (If `agy` is not installed, say so and
   suggest Claude only, or installing it first.)
2. **Budget.** Save quota (`saver`), balance cost and quality (`balanced`, recommended), or always the strongest
   engine (`max`)?
3. **When to delegate.** `automatic` (recommended: I delegate well-defined coding tasks and tell you in one
   line), `ask-first` (I ask every time), or `on-request` (only when you say so)?
4. **Folders never to delegate.** Any folder whose code or data must never reach an external agent (work
   projects, client data, secrets)? Full paths. Any subfolder inside them that may be delegated after all?
5. **Who thinks** (only if the user seems to want it): this session (recommended), or another engine that writes
   the plan with `--edit-mode plan`?

If the user says "you choose", take the recommended answers and say which ones you took.

## 3. Write

- Start from the closest preset in `<root>/presets/` (`claude-only.json`, `claude-and-gemini.json`,
  `two-claude-accounts.json`, `saver.json`), copy it, then change only what the answers require:
  `mode`, `delegation.mode`, `roles`, profiles (for a second account: a `claude-code` profile with an absolute
  `configDir`), engines and `policy.order`.
- Set `"$schema"` to the absolute path of `<root>/config.schema.json`, so editors validate and autocomplete it.
- If `config.json` exists, copy it to `config.bak.json` in the same folder before overwriting it, and keep any
  key the user did not ask to change.
- Write `local.json` as `{ "$schema": "<root>/local.schema.json", "folders": [ { "path": "...", "delegable": false,
  "note": "..." } ] }`. A subfolder that may be delegated gets its own entry with `"delegable": true`.
  Absolute paths only.

## 4. Check

1. `node <root>/doctor.mjs --validate <data folder>/config.json` and the same for `local.json`: both must say valid.
   If not, fix the file and run it again.
2. `node <root>/doctor.mjs`: show the user the result. Fix every `✗` you can; explain each `!` in one line.
3. For each excluded folder, prove the rule works: `node <root>/delegate.mjs --folder <excluded path> --task test
   --title "setup check"` must exit with code 3. Do not run it on a folder that should be delegable: that would
   start a real delegation.
4. `node <root>/delegate.mjs --choose --size small` (and `medium`, `large`): tell the user which engine each size
   gets.

## 5. Tell the user

Briefly: what you set (accounts, budget, delegation mode, excluded folders), which engine each task size goes to,
how to change it later (click thinks, runs or delegation in the LLM Reunion panel; `http://127.0.0.1:47900/config.html`;
or run this setup again), and anything still missing (for example: install `agy`, or sign in a second account
with `CLAUDE_CONFIG_DIR=<dir> claude` and `/login`).

## Rules

- Never add a folder to the delegable side unless the user said so explicitly.
- Never put secrets (tokens, passwords) in these files: LLM Reunion does not need any.
- Do not change files outside the data folder.
