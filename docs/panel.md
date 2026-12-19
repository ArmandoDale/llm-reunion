# Panel Reference

The LLM Reunion side panel opens beside the Claude Code chat on session start (or when you type `/llm-reunion`). It is implemented in `hooks/register.tsx` and shows only the current session's delegations, with a summary of other sessions at the bottom.

## Layout mock-up

```text
 LLM REUNION · my-project                                  14:32

 thinks Claude · runs automatic · delegation automatic
 ✓ this folder can be delegated  ▸ who does what

 Waiting for you ─────────────────────────────────────────
 ! Claude is waiting for your OK
 ✓ H1 Add unit tests for parser                     +42 −3

 Running ─────────────────────────────────────────────────
 (◉o◉) Claude delegating                          for 1:15
 [◉o◉] N1 Refactor config validation              for 0:48
       ▸ editing config.mjs

 ▸ Done (3)

 ▸ Quota  Claude 82% · Gemini 44% ↻ 17:00 · agy 100%

 ▸ Other sessions: 1 working, 1 idle
```

Empty sections (`Waiting for you`, `Running`, `Done`, `Other sessions`) are hidden. When Claude is idle, no delegation is running, and nothing is waiting for you, the panel shows `Everyone is idle.`.

## Main view sections

### Header

Displays `LLM REUNION`, the current working folder basename (`· <folder>`), and the current `HH:MM` clock on the right.

### Rules row

Shows the active delegation settings fetched from `GET /rules?folder=<cwd>` (refreshed every 30 seconds):

- `thinks <value>` — click to cycle `roles.thinker` across `session` (displayed with the primary profile's label, e.g. `Claude`) and each defined engine.
- `runs <value>` — click to cycle `roles.executor` across `auto` (displayed as `automatic`) and each defined engine.
- `delegation <value>` — click to cycle `delegation.mode` across `automatic` (green), `ask-first` (yellow), and `on-request` (yellow).

Each click sends `PUT /rules`, saves `config.json`, and displays a toast (`LLM Reunion: <field> → <updated>`).

Below the clicks, the folder verdict shows either:

- `✓ this folder can be delegated`
- `⊘ this folder is excluded from delegation`

If the server cannot be reached, this block is replaced by `Rules unavailable: LLM Reunion server is stopped or needs a restart.`.

### "who does what"

Click `▸ who does what` (toggles to `▾ who does what`) on the folder verdict line to expand the current selection summary:

- If the folder is excluded: `rule: <path> (<note>)`.
- If `runs` is `automatic`: the `small`, `medium`, and `large` engine priority chains (`small → Hydrogen (Antigravity) › ...`) and `mode <policyMode>: first with quota above threshold`.
- If `runs` is pinned: `every task goes to <executor> (pinned)`.
- Short legend of the three delegation modes and a reminder to click `thinks`, `runs`, or `delegation`.

### Waiting for you

Shown when Claude needs permission or when delegations finished within the last 3 hours and have not been opened in the detail view yet:

- `! Claude is waiting for your OK` when a `PermissionRequest` hook is active.
- One clickable row per unseen finished delegation: `<icon> <tag> <title>` on the left, and on the right either compact diffstat changes (`+54 −2` or `no changes`) for `done`, or the status word (`error`, `blocked`, `stopped`, `excluded folder`).

Clicking a row opens the detail view and marks that delegation as seen, moving it to `Done`.

### Running

Shown when Claude is active (`thinking` or `working`) or at least one delegation in this session has status `working`:

- Claude row: animated face `(◉o◉)` / `(◔o◔)`, `Claude`, current action (`thinking`, `reading <file>`, `editing <file>`, `running <cmd>`, `searching`, `listing folder`, `delegating`), and elapsed time `for <m:ss>`.
- One clickable row per running delegation: face (`[◉o◉]` for `agy` engines, `(◉o◉)` for Claude engines and subagents), short tag, title, and `for <m:ss>`. When a tool is active, a second line displays `▸ <action>`.

Agent tags combine a family prefix with the agent number: `H` (`hydrogen`), `N` (`neon`), `C` (`carbon`), `OR` (`orchestrator`), `CS` (`sonnet` / `claude-sonnet`), `CO` (`opus` / `claude-opus`), and `SA` (Claude subagent).

### Done

Shown when there are finished delegations from the last 24 hours that are already seen or older than 3 hours. Collapsed by default as `▸ Done (<count>)`; click to expand (`▾ Done (<count>)`) and list up to 12 most recent rows with `<icon> <tag> <title>` and completion time `HH:MM`. Click any row to open its detail view.

### Quota

Always shown. Collapsed as `▸ Quota` followed by `unavailable` (if no limits were loaded) or one summary per provider (`Claude`, `Gemini`, `agy`), showing the **lowest** remaining percentage between its 5-hour (`5h`) and weekly (`7d`) windows.

- Colors: green at `50%` and above, yellow from `20%` to `49%`, red below `20%`.
- Below `50%`, the compact row also shows the reset time (`↻ HH:MM` today, or `↻ Day HH:MM` on another day).

Click to expand (`▾ Quota`): displays every `(provider, window)` row with a 12-character bar (`━━━━━━━━────`), exact percentage, and reset time. When `agy` limits are present, a note explains `agy = Claude and GPT models inside Antigravity`.

### Other sessions

Shown when other Claude Code sessions have written events in the last 30 minutes (and have not emitted `SessionEnd`) or still have running delegations. Sessions marked working with no event for more than 10 minutes are counted as idle.

Collapsed as `▸ Other sessions: <N> working, <M> idle`. Click to expand (`▾ Other sessions: ...`) to list each session's folder name, status (`●` green when working, `○` dim when idle), current Claude action or `waiting for OK`, active delegation count (`· <N> delegation(s)`), and last event time `HH:MM`.

## Detail view

Clicking any row in `Running`, `Waiting for you`, or `Done` opens its detail view:

- **Top bar**: `← Back` button, `<tag>`, short model name (e.g. `Neon med`, `Claude Sonnet`), and status (`working`, `done ✓`, `error ✗`, `blocked ✗`, `stopped`, `excluded ⊘`).
- **Metadata**: `Duration <m:ss> [· finished at HH:MM] · <tokens> tokens [· <parent/folder>]`, followed by `Why: size <size> · <reason>` when recorded.
- **`Task`**: the task text sent to the agent (first 6 wrapped lines, with `▸ show all` / `▾ show less` if longer).
- **`Steps (<count>)`**: chronological log of steps (up to 300 stored per delegation; the tail that fits the terminal height is displayed, minimum 4 rows). Each line shows `+<elapsed>`, an icon (`←` task start, `▸` tool done, `✓` finished, `✗` error or `denied: <cmd>`), action summary, and tool duration in seconds. Shows `No steps recorded.` if empty.
- **`Answer`**: the agent's final response (first 12 wrapped lines, with `▸ show all` / `▾ show less` if longer), or `still working…` / `No answer.`.
- **`Changes`**: shown only when `git diff --stat` or untracked new files exist. Lists diffstat lines and `+ <file>` for new untracked files.
- **`Actions`**: shown for normal delegations (hidden for Claude subagents and `excluded` entries):
  - `Stop` (only while `working`): runs `delegate.mjs --stop <id> --session <session>`.
  - `Redo with:`: buttons `Hydrogen`, `Neon`, `Sonnet·agy`, and `Claude Sonnet`, each running `delegate.mjs --redo <id> --model <model> --background --session <session>`.
