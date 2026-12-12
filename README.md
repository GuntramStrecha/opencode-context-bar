# opencode-context-bar

An OpenCode TUI plugin. It replaces the built-in **Context** section in the
right sidebar with a compact usage bar. When subagents run, it adds one bar for
each running subagent.

```text
Context [███████████▒░░░░░░]  65%
60K + 5K / 200K  $1.24   42 tok/s
```

Without a known context limit:

```text
Context 60K
$1.24 spent                   42 tok/s
```

Running subagents get a bar below the main bar:

```text
Explore [██████░░░░░░░░░░░░]  33%
42K / 128K                 18 tok/s
```

- `█` exact usage, taken from the last assistant message token counts
- `▒` rough estimate for streamed content after that message
- `░` free space
- The bar turns yellow at 70% and red at 90% of the model context limit.
- The percentage sits in a fixed width and aligns at the right edge.
- The second line shows usage and cost on the left.
- The cost value has a maximum of 5 characters, including `$`.
- The output speed of the last completed step shows at the right edge as `42 tok/s`.
- Without a known context limit, the plugin shows a plain token count.
- Subagent bars use the child session model limit and the same bar rules.
- A subagent bar disappears when its subagent stops.
- Subagent bars do not show cost. The main cost already includes subagent cost.

## Requirements

- OpenCode v2.4.6 or newer, with the TUI plugin API.
- The plugin SDK `@opencode/plugin` `^2.4.6` (installed automatically).

## Install

Install the global plugin from Git:

```sh
opencode plugin add github:GuntramStrecha/opencode-context-bar
```

This pins the installed commit. To follow the main branch instead:

```sh
opencode plugin add github:GuntramStrecha/opencode-context-bar#main
```

Manual install: add the package to the `plugins` array in
`~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": ["github:GuntramStrecha/opencode-context-bar"]
}
```

Then restart OpenCode, or run `opencode service restart`.

### Hide the built-in Context section

The plugin adds a new section. To replace the built-in section, disable the
built-in one in `~/.config/opencode/cli.json`:

```jsonc
{
  "plugins": ["-opencode.sidebar.context"]
}
```

Keep your other `cli.json` entries.

## Remove

```sh
opencode plugin remove github:GuntramStrecha/opencode-context-bar
```

## How it works

- `index.ts` is the server part. It only declares the plugin identity.
- `tui.tsx` is the TUI part. It registers a renderer in the
  `sidebar.content` slot, before the other sections.
- Exact usage is the sum of input, output, reasoning, cache read, and cache
  write tokens of the last assistant message with usage data.
- The estimate counts the characters of later messages and divides them by 4.
  Tool output is ignored, because it is large and often not in context yet.
- The plugin follows the same rules as the built-in section: it starts after
  the last completed compaction and stops at the revert boundary.
- Speed is the output token count of the last completed step, divided by the
  time from its first token to its completion. Reasoning tokens are not in the
  count. A reasoning model therefore shows a lower value than the raw rate.
- For each running subagent, the plugin reads the child session messages and
  applies the same exact and estimate rules. The child session model provides
  the context limit.
- The plugin reads running jobs with `data.job.list`. OpenCode v2.4.0 added
  this experimental API. The plugin requires v2.4.6. The main bar does not
  depend on it.
- The plugin excludes the parent job of a child session, so a child session
  does not show a duplicate bar.

## Tuning

Edit `tui.tsx`:

| Constant            | Default | Effect                       |
| ------------------- | ------- | ---------------------------- |
| `BAR_WIDTH`         | `18`    | Number of bar cells          |
| `AGENT_LABEL_WIDTH` | `10`    | Maximum subagent label cells |
| `PERCENT_WIDTH`     | `3`     | Fixed width of the percent  |
| `WARN_PERCENT`      | `70`    | Yellow threshold             |
| `DANGER_PERCENT`    | `90`    | Red threshold                |
| `CHARS_PER_TOKEN`   | `4`     | Divisor for the estimate     |
| `BAR_USED`          | `█`     | Glyph for exact usage        |
| `BAR_ESTIMATE`      | `▒`     | Glyph for the estimate       |
| `BAR_FREE`          | `░`     | Glyph for free space         |

**NOTE**
The block glyphs are East Asian Ambiguous. Some terminals draw them
double-width. If the bar misaligns, use the thin-line glyphs `━`, `┄`, and
`─`.

**NOTE**
Subagent bars use the experimental `data.job.list` API. OpenCode v2.4.0 added
it. A future release can change the API. The main bar continues to work if the
API is absent.

## Development

Clone the repository into `~/.config/opencode/plugins/` for automatic global
loading, or add its absolute path to the `plugins` array in
`opencode.jsonc`. A local plugin directory needs a `package.json` with `name`
and `exports`.

## License

MIT
