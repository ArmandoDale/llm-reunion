# LLM Reunion configuration presets

Ready-made starting configurations for `~/.llm-reunion/config.json`.

| Preset | For whom | What it changes |
|---|---|---|
| [`claude-only.json`](claude-only.json) | Users with Claude Code only (no Antigravity CLI) | Removes the `agy` profile and uses only `haiku-claude` and `sonnet-claude` across all task sizes |
| [`claude-and-gemini.json`](claude-and-gemini.json) | Standard setup with Claude Code and Antigravity (`agy`) | Matches `DEFAULT_CONFIG` (`balanced` mode with `hydrogen`, `neon`, `sonnet-agy`, and `sonnet-claude`) |
| [`two-claude-accounts.json`](two-claude-accounts.json) | Users with a second Claude Code account plus Antigravity | Adds profile `second` and engine `sonnet-second` as the last fallback in every order |
| [`saver.json`](saver.json) | Users who want to conserve quota and prefer cheaper models | Starts from defaults with `mode: "saver"`, `policy.quotaThreshold: 20`, and `delegation.mode: "automatic"` |

## How to use a preset

1. Copy the preset you want to `~/.llm-reunion/config.json` (or run the `llm-reunion:setup` skill in Claude Code).
2. Run the self-check to verify your setup:

   ```sh
   node doctor.mjs
   ```

   You can also validate a file before copying it:

   ```sh
   node doctor.mjs --validate presets/saver.json
   ```

## Note on `two-claude-accounts.json`

LLM Reunion does not expand `~` in `profiles.<name>.configDir`. After copying `two-claude-accounts.json`, replace `"~/.claude-second"` with an **absolute path** — especially on Windows (for example, `C:\\Users\\<you>\\.claude-second`, or `/home/<you>/.claude-second` on Linux/macOS). Then initialize that folder by running:

```sh
CLAUDE_CONFIG_DIR=<your-absolute-path> claude
```

and signing in with `/login`.
