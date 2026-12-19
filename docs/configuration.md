# Configuration Reference

LLM Reunion keeps user configuration outside the plugin folder so plugin updates do not overwrite your settings.

Ready-made configuration templates will be available in [`presets/`](../presets/), and the JSON schema in [`config.schema.json`](../config.schema.json) (both are currently being added).

## File locations and environment variables

By default, LLM Reunion stores all user data in `~/.llm-reunion/`:

| Path | Purpose | Override |
|---|---|---|
| `~/.llm-reunion/` | Data directory | `LLM_REUNION_HOME` |
| `~/.llm-reunion/config.json` | Profiles, engines, roles, delegation mode, policy | `LLM_REUNION_CONFIG` (or `LLM_REUNION_HOME`) |
| `~/.llm-reunion/config.bak.json` | Automatic backup written before server saves `config.json` | Derived from `config.json` path |
| `~/.llm-reunion/local.json` | Per-machine folder delegation rules | `LLM_REUNION_LOCAL` (or `LLM_REUNION_HOME`) |
| `~/.llm-reunion/events.jsonl` | Shared event log | `LLM_REUNION_HOME` |

`LLM_REUNION_PORT` changes the port used by `server.mjs`, `start.mjs`, and `delegate.mjs` (default `47900`). Note that `hooks/hooks.json`, `hooks/register.tsx`, and `.claude-plugin/plugin.json` target `127.0.0.1:47900`, so keep the default port unless you update those files as well.

If `config.json` does not exist, LLM Reunion uses `DEFAULT_CONFIG` from `lib/config.mjs`. If `local.json` does not exist, all folders are delegable.

## `config.json` keys

### Top-level keys

| Key | Type | Allowed values | Default | Effect on behaviour |
|---|---|---|---|---|
| `version` | number | `1` | `1` | Configuration format version. |
| `mode` | string | `"saver"`, `"balanced"`, `"max"` | `"balanced"` | Selects which row of `policy.order` and `policy.effort` is used when `roles.executor` is `"auto"` (unless `--mode` overrides it). |
| `profiles` | object | Map of profile name to profile object | `main`, `antigravity` | Defines accounts/clients. Exactly one profile must have `"primary": true`. |
| `engines` | array | List of engine objects | `hydrogen`, `neon`, `sonnet-agy`, `sonnet-claude` | Named combinations of profile, model family, and quota group. |
| `roles` | object | `{ thinker, executor }` (optional) | `{ thinker: "session", executor: "auto" }` | Controls who plans and who executes tasks. |
| `delegation` | object | `{ mode }` (optional) | `{ mode: "automatic" }` | Controls whether Claude delegates automatically, asks first, or waits for a request. |
| `policy` | object | `{ quotaThreshold, effort, order, review }` | See below | Rules for automatic engine selection (`chooseEngine`). |

### `profiles.<name>`

| Key | Type | Allowed values | Default | Effect on behaviour |
|---|---|---|---|---|
| `type` | string | `"claude-code"`, `"agy"` | — | Selects which CLI runs engines on this profile (`claude -p` vs `agy`). |
| `label` | string | Any string | `"Claude"` / `"Antigravity"` | Display label shown in the panel (`thinks`, `runs`) and `GET /rules`. |
| `primary` | boolean | `true` / `false` (optional) | `true` on `main` | Marks the primary profile. Exactly one profile must have `primary: true`. Its `label` is shown when `roles.thinker` is `"session"`, and it is the default `--profile` for Claude engines. |
| `configDir` | string \| `null` | Directory path or `null` (`claude-code` only) | `null` | Passed as `CLAUDE_CONFIG_DIR` when spawning `claude -p`, letting you use a second Claude account. Must exist as a directory before use. |
| `executable` | string \| `null` | Executable path or name, or `null` (`agy` only) | `null` | Overrides the `agy` binary path for this profile. When `null` or empty, LLM Reunion uses `%LOCALAPPDATA%\agy\bin\agy.exe` on Windows if present, otherwise `agy` from `PATH`. |

### `engines[]`

| Key | Type | Allowed values | Default | Effect on behaviour |
|---|---|---|---|---|
| `id` | string | Unique non-empty string | See defaults | Referenced by `roles.thinker`, `roles.executor`, and `policy.order`. |
| `profile` | string | Key in `profiles` | — | Profile used to run this engine. Must match the model family's client type. |
| `model` | string | One of the model families below | — | Model family passed to `agy` or `claude -p`. |
| `cost` | number | `1`–`5` in UI | `1`–`3` | Descriptive metadata shown in `config.html` (not used by `chooseEngine`). |
| `quality` | number | `1`–`5` in UI | `2`–`4` | Descriptive metadata shown in `config.html` (not used by `chooseEngine`). |
| `quota` | string \| `null` | Quota group name from `/usage` (e.g. `"Gemini Models"`, `"Claude and GPT models"`) or `null` | See defaults | When non-null, `chooseEngine` checks `/usage` rows with this `group` against `policy.quotaThreshold`. When `null`, the engine is treated as always available. |

Built-in model families (`FAMILIES` in `lib/config.mjs`):

| Family key | Profile `type` | Underlying model ID | Allowed `--effort` | Default effort |
|---|---|---|---|---|
| `hydrogen` | `agy` | `gemini-4-hydrogen-<effort>` | `low`, `medium`, `high`, `xhigh` | `medium` |
| `neon` | `agy` | `gemini-4-neon-<effort>` | `low`, `medium`, `high`, `xhigh` | `medium` |
| `carbon` | `agy` | `gemini-4-carbon-<effort>` | `low`, `medium`, `high` | `medium` |
| `orchestrator` | `agy` | `gemini-pro-orchestrator-neon` | none | `null` |
| `opus` | `agy` | `claude-opus-5-5-<effort>` | `low`, `medium`, `high` | `medium` |
| `sonnet` | `agy` | `claude-sonnet-5-5-<effort>` | `low`, `medium`, `high` | `medium` |
| `claude-sonnet` | `claude-code` | `sonnet` | none | `null` |
| `claude-opus` | `claude-code` | `opus` | none | `null` |
| `claude-haiku` | `claude-code` | `haiku` | none | `null` |

### `roles` and `delegation`

| Key | Type | Allowed values | Default | Effect on behaviour |
|---|---|---|---|---|
| `roles.thinker` | string | `"session"` or an engine `id` | `"session"` | Injected into Claude's system prompt. `"session"` means Claude plans directly; an engine ID instructs Claude to have that engine plan via `delegate.mjs --edit-mode plan`. |
| `roles.executor` | string | `"auto"` or an engine `id` | `"auto"` | `"auto"` runs `chooseEngine` using `--size`, `mode`, and quota. A fixed engine ID pins every delegation (when `--model` is omitted) to that engine and its profile. |
| `delegation.mode` | string | `"automatic"`, `"ask-first"`, `"on-request"` | `"automatic"` | Injected into Claude's system prompt: delegate without asking (`automatic`), ask before delegating (`ask-first`), or delegate only when explicitly asked (`on-request`). |

### `policy`

| Key | Type | Allowed values | Default | Effect on behaviour |
|---|---|---|---|---|
| `policy.quotaThreshold` | number | `0`–`100` | `10` | Minimum remaining quota percentage required for `chooseEngine` to pick an engine whose `quota` is non-null. |
| `policy.effort` | object | `{ saver, balanced, max }` with `"low"`, `"medium"`, `"high"`, `"xhigh"` | `{ saver: "low", balanced: "medium", max: "high" }` | Default `--effort` passed by `chooseEngine` for the active `mode` (on effort-capable `agy` models). |
| `policy.order` | object | `{ saver, balanced, max }` → `{ small, medium, large }` → array of engine `id`s | See `DEFAULT_CONFIG` | Priority list checked in order by `chooseEngine` for each `(mode, size)` pair. |
| `policy.review` | string | `"primary"` | `"primary"` | Reserved setting stored in `config.json` (default `"primary"`). |

## `local.json` keys

`local.json` controls which folders on this machine may be delegated. Paths are normalized case-insensitively with forward slashes; when multiple rules match a folder or its ancestors, **the longest (most specific) matching path wins**.

| Key | Type | Allowed values | Default | Effect on behaviour |
|---|---|---|---|---|
| `folders` | array | Array of folder rule objects | `[]` | List of folder rules evaluated by `folderRule()`. |
| `folders[].path` | string | Non-empty folder path | — | Target folder (applies to the folder and all subfolders). |
| `folders[].delegable` | boolean | `true`, `false` (optional) | `false` when omitted | `false` (or omitted) blocks delegation (exit code 3 in `delegate.mjs`, warning in panel and system prompt). `true` allows delegation, overriding an excluded parent. |
| `folders[].note` | string | Any string (optional) | None | Reason shown in error messages, the panel's `who does what` section, and the `refused` event. |

## Three ways to change configuration

1. **Panel clicks**: click `thinks`, `runs`, or `delegation` in the [side panel](panel.md#rules-row) to cycle `roles.thinker`, `roles.executor`, or `delegation.mode`. Each click sends `PUT /rules`, validates and saves `config.json` (with a `config.bak.json` backup), and updates the system prompt on the next turn.
2. **Web page (`http://127.0.0.1:47900/config.html`)**: edit `mode`, `profiles`, `engines`, and `policy` in the browser, check the live engine preview (`GET /config/choice`), and click **Save configuration** (`PUT /config`). `config.html` does not edit `roles`, `delegation` or `local.json`; saving keeps them as they are.
3. **Editing the JSON files directly**: edit `~/.llm-reunion/config.json` and `~/.llm-reunion/local.json` with any editor. `delegate.mjs` and the server read them fresh from disk; the panel refreshes `/rules` every 30 seconds.

## Recipes

Each recipe below is a complete, valid file you can copy into `~/.llm-reunion/config.json` (or `~/.llm-reunion/local.json` where noted).

### Only Claude

Use when `agy` is not installed or you want all delegations to run through Claude Code only.

```json
{
  "version": 1,
  "mode": "balanced",
  "profiles": {
    "main": { "type": "claude-code", "label": "Claude", "configDir": null, "primary": true }
  },
  "engines": [
    { "id": "haiku-claude", "profile": "main", "model": "claude-haiku", "cost": 1, "quality": 2, "quota": null },
    { "id": "sonnet-claude", "profile": "main", "model": "claude-sonnet", "cost": 3, "quality": 4, "quota": null }
  ],
  "roles": { "thinker": "session", "executor": "auto" },
  "delegation": { "mode": "automatic" },
  "policy": {
    "quotaThreshold": 10,
    "effort": { "saver": "low", "balanced": "medium", "max": "high" },
    "order": {
      "saver": { "small": ["haiku-claude", "sonnet-claude"], "medium": ["haiku-claude", "sonnet-claude"], "large": ["sonnet-claude"] },
      "balanced": { "small": ["haiku-claude", "sonnet-claude"], "medium": ["sonnet-claude"], "large": ["sonnet-claude"] },
      "max": { "small": ["sonnet-claude"], "medium": ["sonnet-claude"], "large": ["sonnet-claude"] }
    },
    "review": "primary"
  }
}
```

### Claude + Gemini

Use for the standard default setup: Gemini (`hydrogen`, `neon`) and `sonnet-agy` via `agy`, falling back to `claude-sonnet`.

```json
{
  "version": 1,
  "mode": "balanced",
  "profiles": {
    "main": { "type": "claude-code", "label": "Claude", "configDir": null, "primary": true },
    "antigravity": { "type": "agy", "label": "Antigravity", "executable": null }
  },
  "engines": [
    { "id": "hydrogen", "profile": "antigravity", "model": "hydrogen", "cost": 1, "quality": 2, "quota": "Gemini Models" },
    { "id": "neon", "profile": "antigravity", "model": "neon", "cost": 2, "quality": 4, "quota": "Gemini Models" },
    { "id": "sonnet-agy", "profile": "antigravity", "model": "sonnet", "cost": 2, "quality": 3, "quota": "Claude and GPT models" },
    { "id": "sonnet-claude", "profile": "main", "model": "claude-sonnet", "cost": 3, "quality": 4, "quota": null }
  ],
  "roles": { "thinker": "session", "executor": "auto" },
  "delegation": { "mode": "automatic" },
  "policy": {
    "quotaThreshold": 10,
    "effort": { "saver": "low", "balanced": "medium", "max": "high" },
    "order": {
      "saver": { "small": ["hydrogen", "sonnet-agy", "sonnet-claude"], "medium": ["hydrogen", "neon", "sonnet-agy", "sonnet-claude"], "large": ["neon", "sonnet-agy", "sonnet-claude"] },
      "balanced": { "small": ["hydrogen", "neon", "sonnet-claude"], "medium": ["neon", "sonnet-agy", "sonnet-claude"], "large": ["neon", "sonnet-claude", "sonnet-agy"] },
      "max": { "small": ["neon", "sonnet-claude", "hydrogen"], "medium": ["neon", "sonnet-claude", "sonnet-agy"], "large": ["neon", "sonnet-claude", "sonnet-agy"] }
    },
    "review": "primary"
  }
}
```

### Two Claude accounts

Use when you have a second Claude Code account signed in under a separate `CLAUDE_CONFIG_DIR` (run `CLAUDE_CONFIG_DIR=/path/to/claude-alt claude` and `/login` once first).

```json
{
  "version": 1,
  "mode": "balanced",
  "profiles": {
    "main": { "type": "claude-code", "label": "Claude Main", "configDir": null, "primary": true },
    "alt": { "type": "claude-code", "label": "Claude Alt", "configDir": "/path/to/claude-alt" }
  },
  "engines": [
    { "id": "sonnet-alt", "profile": "alt", "model": "claude-sonnet", "cost": 2, "quality": 4, "quota": null },
    { "id": "sonnet-main", "profile": "main", "model": "claude-sonnet", "cost": 3, "quality": 4, "quota": null }
  ],
  "roles": { "thinker": "session", "executor": "auto" },
  "delegation": { "mode": "automatic" },
  "policy": {
    "quotaThreshold": 10,
    "effort": { "saver": "low", "balanced": "medium", "max": "high" },
    "order": {
      "saver": { "small": ["sonnet-alt", "sonnet-main"], "medium": ["sonnet-alt", "sonnet-main"], "large": ["sonnet-alt", "sonnet-main"] },
      "balanced": { "small": ["sonnet-alt", "sonnet-main"], "medium": ["sonnet-alt", "sonnet-main"], "large": ["sonnet-alt", "sonnet-main"] },
      "max": { "small": ["sonnet-alt", "sonnet-main"], "medium": ["sonnet-alt", "sonnet-main"], "large": ["sonnet-alt", "sonnet-main"] }
    },
    "review": "primary"
  }
}
```

### Save Gemini quota

Use when you want lighter models (`hydrogen`), `low` effort, and a higher reserve (`quotaThreshold: 25`) before falling back to Claude.

```json
{
  "version": 1,
  "mode": "saver",
  "profiles": {
    "main": { "type": "claude-code", "label": "Claude", "configDir": null, "primary": true },
    "antigravity": { "type": "agy", "label": "Antigravity", "executable": null }
  },
  "engines": [
    { "id": "hydrogen", "profile": "antigravity", "model": "hydrogen", "cost": 1, "quality": 2, "quota": "Gemini Models" },
    { "id": "neon", "profile": "antigravity", "model": "neon", "cost": 2, "quality": 4, "quota": "Gemini Models" },
    { "id": "sonnet-agy", "profile": "antigravity", "model": "sonnet", "cost": 2, "quality": 3, "quota": "Claude and GPT models" },
    { "id": "sonnet-claude", "profile": "main", "model": "claude-sonnet", "cost": 3, "quality": 4, "quota": null }
  ],
  "roles": { "thinker": "session", "executor": "auto" },
  "delegation": { "mode": "automatic" },
  "policy": {
    "quotaThreshold": 25,
    "effort": { "saver": "low", "balanced": "medium", "max": "high" },
    "order": {
      "saver": { "small": ["hydrogen", "sonnet-agy", "sonnet-claude"], "medium": ["hydrogen", "neon", "sonnet-agy", "sonnet-claude"], "large": ["neon", "sonnet-agy", "sonnet-claude"] },
      "balanced": { "small": ["hydrogen", "neon", "sonnet-claude"], "medium": ["neon", "sonnet-agy", "sonnet-claude"], "large": ["neon", "sonnet-claude", "sonnet-agy"] },
      "max": { "small": ["neon", "sonnet-claude", "hydrogen"], "medium": ["neon", "sonnet-claude", "sonnet-agy"], "large": ["neon", "sonnet-claude", "sonnet-agy"] }
    },
    "review": "primary"
  }
}
```

### Always Neon

Use when you want every delegation to go straight to `neon` regardless of size or quota.

```json
{
  "version": 1,
  "mode": "balanced",
  "profiles": {
    "main": { "type": "claude-code", "label": "Claude", "configDir": null, "primary": true },
    "antigravity": { "type": "agy", "label": "Antigravity", "executable": null }
  },
  "engines": [
    { "id": "hydrogen", "profile": "antigravity", "model": "hydrogen", "cost": 1, "quality": 2, "quota": "Gemini Models" },
    { "id": "neon", "profile": "antigravity", "model": "neon", "cost": 2, "quality": 4, "quota": "Gemini Models" },
    { "id": "sonnet-agy", "profile": "antigravity", "model": "sonnet", "cost": 2, "quality": 3, "quota": "Claude and GPT models" },
    { "id": "sonnet-claude", "profile": "main", "model": "claude-sonnet", "cost": 3, "quality": 4, "quota": null }
  ],
  "roles": { "thinker": "session", "executor": "neon" },
  "delegation": { "mode": "automatic" },
  "policy": {
    "quotaThreshold": 10,
    "effort": { "saver": "low", "balanced": "medium", "max": "high" },
    "order": {
      "saver": { "small": ["hydrogen", "sonnet-agy", "sonnet-claude"], "medium": ["hydrogen", "neon", "sonnet-agy", "sonnet-claude"], "large": ["neon", "sonnet-agy", "sonnet-claude"] },
      "balanced": { "small": ["hydrogen", "neon", "sonnet-claude"], "medium": ["neon", "sonnet-agy", "sonnet-claude"], "large": ["neon", "sonnet-claude", "sonnet-agy"] },
      "max": { "small": ["neon", "sonnet-claude", "hydrogen"], "medium": ["neon", "sonnet-claude", "sonnet-agy"], "large": ["neon", "sonnet-claude", "sonnet-agy"] }
    },
    "review": "primary"
  }
}
```

### Ask before delegating

Use when you want Claude to propose the engine and reason and wait for your confirmation before running `delegate.mjs`.

```json
{
  "version": 1,
  "mode": "balanced",
  "profiles": {
    "main": { "type": "claude-code", "label": "Claude", "configDir": null, "primary": true },
    "antigravity": { "type": "agy", "label": "Antigravity", "executable": null }
  },
  "engines": [
    { "id": "hydrogen", "profile": "antigravity", "model": "hydrogen", "cost": 1, "quality": 2, "quota": "Gemini Models" },
    { "id": "neon", "profile": "antigravity", "model": "neon", "cost": 2, "quality": 4, "quota": "Gemini Models" },
    { "id": "sonnet-agy", "profile": "antigravity", "model": "sonnet", "cost": 2, "quality": 3, "quota": "Claude and GPT models" },
    { "id": "sonnet-claude", "profile": "main", "model": "claude-sonnet", "cost": 3, "quality": 4, "quota": null }
  ],
  "roles": { "thinker": "session", "executor": "auto" },
  "delegation": { "mode": "ask-first" },
  "policy": {
    "quotaThreshold": 10,
    "effort": { "saver": "low", "balanced": "medium", "max": "high" },
    "order": {
      "saver": { "small": ["hydrogen", "sonnet-agy", "sonnet-claude"], "medium": ["hydrogen", "neon", "sonnet-agy", "sonnet-claude"], "large": ["neon", "sonnet-agy", "sonnet-claude"] },
      "balanced": { "small": ["hydrogen", "neon", "sonnet-claude"], "medium": ["neon", "sonnet-agy", "sonnet-claude"], "large": ["neon", "sonnet-claude", "sonnet-agy"] },
      "max": { "small": ["neon", "sonnet-claude", "hydrogen"], "medium": ["neon", "sonnet-claude", "sonnet-agy"], "large": ["neon", "sonnet-claude", "sonnet-agy"] }
    },
    "review": "primary"
  }
}
```

### Never delegate a folder (`~/.llm-reunion/local.json`)

Use to block delegation in confidential repositories so `delegate.mjs` refuses them with exit code 3.

```json
{
  "folders": [
    { "path": "/path/to/work", "delegable": false, "note": "client code, never delegate" }
  ]
}
```

### Allow one subfolder inside an excluded folder (`~/.llm-reunion/local.json`)

Use when an entire parent directory is excluded except one open-source or scratch project inside it.

```json
{
  "folders": [
    { "path": "/path/to/work", "delegable": false, "note": "client repositories" },
    { "path": "/path/to/work/open-source-tool", "delegable": true, "note": "public repo, ok to delegate" }
  ]
}
```

### Let another engine plan (`roles.thinker`)

Use when you want Neon to write the implementation plan (via `--edit-mode plan`) while Claude coordinates and reviews.

```json
{
  "version": 1,
  "mode": "balanced",
  "profiles": {
    "main": { "type": "claude-code", "label": "Claude", "configDir": null, "primary": true },
    "antigravity": { "type": "agy", "label": "Antigravity", "executable": null }
  },
  "engines": [
    { "id": "hydrogen", "profile": "antigravity", "model": "hydrogen", "cost": 1, "quality": 2, "quota": "Gemini Models" },
    { "id": "neon", "profile": "antigravity", "model": "neon", "cost": 2, "quality": 4, "quota": "Gemini Models" },
    { "id": "sonnet-agy", "profile": "antigravity", "model": "sonnet", "cost": 2, "quality": 3, "quota": "Claude and GPT models" },
    { "id": "sonnet-claude", "profile": "main", "model": "claude-sonnet", "cost": 3, "quality": 4, "quota": null }
  ],
  "roles": { "thinker": "neon", "executor": "auto" },
  "delegation": { "mode": "automatic" },
  "policy": {
    "quotaThreshold": 10,
    "effort": { "saver": "low", "balanced": "medium", "max": "high" },
    "order": {
      "saver": { "small": ["hydrogen", "sonnet-agy", "sonnet-claude"], "medium": ["hydrogen", "neon", "sonnet-agy", "sonnet-claude"], "large": ["neon", "sonnet-agy", "sonnet-claude"] },
      "balanced": { "small": ["hydrogen", "neon", "sonnet-claude"], "medium": ["neon", "sonnet-agy", "sonnet-claude"], "large": ["neon", "sonnet-claude", "sonnet-agy"] },
      "max": { "small": ["neon", "sonnet-claude", "hydrogen"], "medium": ["neon", "sonnet-claude", "sonnet-agy"], "large": ["neon", "sonnet-claude", "sonnet-agy"] }
    },
    "review": "primary"
  }
}
```
