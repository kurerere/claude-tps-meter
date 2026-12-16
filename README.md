# tps-meter

A Claude Desktop mod that shows the model's decode speed (tok/s) beside the prompt, measured the way the Claude Code status line measures it.

## What it shows

The mod draws in the desktop Code tab's `BesidePrompt` slot — the gutter to the right of the message box — adapting to the columns available there:

- while a response streams: `~547 tok/s` (estimated from the characters received so far), with the turn average or TTFT on a second line when there is room
- after a response: `avg 623 tok/s` and `TTFT: 8.4s` when the gutter is wide enough
- narrow gutters (3–5 columns): the number over `tok/s` (or `t/s`)
- fewer than 3 columns: nothing is drawn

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

`hooks/register.tsx` holds the hooks (`session.start`, `prompt.submit`, `turn.start`, `turn.step`, and `ui.render` for `BesidePrompt`), `types/index.d.ts` declares the plugin state contract, and `tests/register.test.tsx` covers the rate math and rendering.
