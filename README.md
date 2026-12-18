# tps-meter

A Claude Desktop mod that shows the model's decode speed (tok/s) in a small floating capsule above the right end of the prompt, measured the way the Claude Code status line measures it.

## What it shows

In the desktop Code tab:

- while a response streams: `~547 tok/s` with `TTFT: 1.2s` (or the turn average once a step finishes); the rate is estimated from the characters received so far
- when the turn ends: `avg 623 tok/s` with `TTFT: 8.4s`
- the capsule floats above the prompt's upper-right corner, so the conversation below never shifts
- a narrow chat pane drops the second reading first, then the `avg` prefix and unit, down to `1.2k t/s`; too narrow and it draws nothing

The turn average uses the same window as the status line's rate chip (`avg N tok/s (TTFT: ...)`): output tokens over the window from the first reasoning token (or the request start when a response has no thinking) to the response end. Bursts shorter than 100 ms or faster than 10,000 tok/s are dropped, and subagent requests are not counted.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install tps-meter --marketplace kurerere/claude-tps-meter
```

From a shell:

```
claude plugin install tps-meter --marketplace kurerere/claude-tps-meter
```

In the Claude Desktop app: click **+** next to the prompt box, open **Plugins**, add the marketplace `kurerere/claude-tps-meter`, then add **tps-meter**.

## Development

```
claude plugin validate .
claude plugin test .
```

`hooks/register.tsx` holds the hooks (`session.start`, `prompt.submit`, `turn.start`, `turn.complete`, `turn.step`, and `ui.render` for `BesidePrompt`), `types/index.d.ts` declares the plugin state contract, and `tests/register.test.tsx` covers the rate math and rendering.
