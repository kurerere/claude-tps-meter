# tps-meter

A Claude Desktop mod that shows the model's decode speed (tok/s) as the reply streams and its turn average at the end of the reply, measured the way the Claude Code status line measures it.

## What it shows

In the desktop Code tab:

- while a response streams, in the spinner row beside the working words: `Working…  ~547 tok/s  TTFT: 1.2s` (the rate estimated from the characters received so far)
- when the turn ends, a row at the end of the transcript: `avg 623 tok/s  TTFT: 8.4s`
- each finished turn keeps its own row as the conversation scrolls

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

`hooks/register.tsx` holds the hooks (`session.start`, `prompt.submit`, `turn.start`, `turn.complete`, `turn.step`, and `ui.render` for `Spinner` and `Placed`), `types/index.d.ts` declares the plugin state contract, and `tests/register.test.tsx` covers the rate math and rendering.
