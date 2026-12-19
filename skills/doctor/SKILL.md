---
name: doctor
description: Checks a LLM Reunion installation and fixes what it can. Runs doctor.mjs (Node version, data folder, config.json and local.json validity, local server, claude and agy clients, engine choice per task size, extra Claude profiles) and explains every warning. Use it when LLM Reunion does not work as expected, the panel is empty or says rules are not available, a delegation fails or is blocked, Gemini is never chosen, or after changing the configuration.
---

# LLM Reunion doctor

## Run

The plugin root is two folders above this skill's base directory (`<base>/../..`).

```
node <root>/doctor.mjs
```

Each line is `✓` (fine), `!` (warning) or `✗` (failure), followed by `fix:` with the exact thing to do.
`--json` gives the same as data; `--validate <file>` checks one config or local file.

## Act

- Fix every `✗` that you can fix inside the data folder (`~/.llm-reunion` or `$LLM_REUNION_HOME`): an invalid
  `config.json` or `local.json` (keep a `.bak.json` copy before editing; `docs/configuration.md` has every key).
  Run the doctor again after each fix.
- Things you must not do yourself, ask the user instead: installing software, signing in to an account,
  stopping a process you did not start, editing files outside the data folder.
- `server` warning: the server starts with the next Claude Code session; to start it now, run
  `node <root>/server.mjs` in the background.
- `agy` warning: Gemini engines are skipped until the Antigravity CLI is installed and signed in; delegation
  still works with Claude engines.
- For symptoms the doctor does not cover, read `<root>/docs/troubleshooting.md`.

## Tell the user

One line per problem found: what it was, what you did or what they must do. End with the doctor's final state.
