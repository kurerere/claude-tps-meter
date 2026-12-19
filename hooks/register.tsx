import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { LiveRate, StepRate, TpsSnapshot } from '../types'

const snapshot = atom(
  { plugin: 'tps-meter', key: 'snapshot' } as const,
  { steps: [], live: null } as TpsSnapshot,
  { shape: 'snapshot-3' },
)

const EMPTY: TpsSnapshot = { steps: [], live: null }
const TICK_MS = 150

// The status line's transcript analysis (Magpie's DecodeOf) drops bursts
// shorter than this and speeds past this bound.
const MIN_DECODE_MS = 100
const MAX_DECODE_SPEED = 10000

// Token estimate for a live stream, before the response reports its
// output_tokens. ~3.8 ASCII characters or ~1.4 others per token.
function estimateTokens(text: string): number {
  let ascii = 0
  let other = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 128) ascii += 1
    else {
      other += 1
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) i += 1
      }
    }
  }
  return ascii / 3.8 + other / 1.4
}

function stepOf(
  index: number,
  tokens: number,
  startedAt: number,
  endedAt: number,
  firstThinkingAt: number | null,
): StepRate {
  const firstAt = firstThinkingAt ?? startedAt
  const windowMs = Math.max(0, endedAt - firstAt)
  const valid =
    tokens > 0 &&
    windowMs >= MIN_DECODE_MS &&
    tokens * 1000 <= MAX_DECODE_SPEED * windowMs
  return {
    index,
    tokens,
    windowMs,
    rate: valid ? tokens / (windowMs / 1000) : null,
    ttftMs: firstThinkingAt === null ? null : Math.max(0, firstThinkingAt - startedAt),
  }
}

function turnAverage(steps: readonly StepRate[]): number | null {
  let sum = 0
  let count = 0
  for (const step of steps) {
    if (step.rate !== null) {
      sum += step.rate
      count += 1
    }
  }
  return count === 0 ? null : sum / count
}

function formatRate(rate: number): string {
  return rate >= 1000 ? `${(rate / 1000).toFixed(1)}k` : `${Math.round(rate)}`
}

function formatTtft(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await update($, snapshot, () => EMPTY)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    // The status line's turn starts at the last user prompt: start over.
    await update($, snapshot, s => ({ ...s, steps: [] }))
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      await update($, snapshot, s => ({ ...s, steps: [], live: null }))
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) $.ui.invalidate('ui.render')
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) {
      return yield* next(e)
    }

    const id = `${e.turnId}:${e.index}`
    const stream = next(e)
    void stream.result.catch(() => undefined)
    const startedAt = await $.clock.now()
    let firstThinkingAt: number | null = null
    let tokens = 0
    let active = true

    const timer = $.clock.every(TICK_MS, async () => {
      if (!active) return
      const now = await $.clock.now()
      if (!active) return
      const windowMs = now - (firstThinkingAt ?? startedAt)
      if (tokens <= 0 || windowMs < MIN_DECODE_MS) return
      const rate = tokens / (windowMs / 1000)
      const live: LiveRate = {
        id,
        rate: rate <= MAX_DECODE_SPEED ? rate : null,
        ttftMs: firstThinkingAt === null ? null : firstThinkingAt - startedAt,
      }
      await update($, snapshot, s => (active ? { ...s, live } : s))
    })

    let recorded = false
    try {
      for await (const chunk of stream) {
        if (chunk.kind === 'thinking') {
          if (firstThinkingAt === null) {
            firstThinkingAt = await $.clock.now()
          }
          tokens += estimateTokens(chunk.text)
        } else if (chunk.kind === 'text') {
          tokens += estimateTokens(chunk.text)
        } else if (chunk.kind === 'input') {
          tokens += estimateTokens(chunk.json)
        }
        yield chunk
      }
      const endedAt = await $.clock.now()
      const result = await stream.result

      active = false
      timer.cancel()

      const usage = result.usage
      const step =
        usage == null
          ? null
          : stepOf(e.index, usage.output_tokens, startedAt, endedAt, firstThinkingAt)
      await update($, snapshot, s => ({
        ...s,
        steps: step === null ? s.steps : [...s.steps, step],
        live: s.live?.id === id ? null : s.live,
      }))
      recorded = true
    } finally {
      active = false
      timer.cancel()
      if (!recorded) {
        await update($, snapshot, s =>
          s.live?.id === id ? { ...s, live: null } : s,
        )
      }
    }
  })

  on('ui.render', { component: 'BesidePrompt', surface: 'desktop' }, async ($, e, next) => {
    const state = await read($, snapshot)
    const live = e.props.isWorking ? state.live : null
    const avg = turnAverage(state.steps)
    const last = state.steps.at(-1)
    const ttft = last?.ttftMs ?? null
    const room = e.props.floatColumns - 5

    const isLive = live !== null && live.rate !== null
    const rawRate = isLive ? live.rate : avg
    if (rawRate === null) return next(e)

    const value = formatRate(rawRate)
    const primary = isLive ? `~${value} tok/s` : `avg ${value} tok/s`
    const bare = isLive ? primary : `${value} tok/s`
    const short = `${value} t/s`
    let secondary: string | null = null
    if (isLive) {
      if (avg !== null) secondary = `avg ${formatRate(avg)} tok/s`
      else if (live.ttftMs !== null) secondary = `TTFT: ${formatTtft(live.ttftMs)}`
    } else if (ttft !== null) {
      secondary = `TTFT: ${formatTtft(ttft)}`
    }

    const fullWidth = primary.length + (secondary === null ? 0 : 3 + secondary.length)
    const { Box, Text } = $.ui.resolve(e)

    if (secondary !== null && fullWidth <= room) {
      return (
        <Box
          position="absolute"
          anchor="above"
          right={1.2}
          bottom={0.5}
          borderStyle="round"
          borderDimColor
          backgroundColor="userMessageBackground"
          paddingX="sm"
          gap="sm"
        >
          <Text tabular>{primary}</Text>
          <Text dimColor tabular>
            {secondary}
          </Text>
        </Box>
      )
    }

    let single: string | null = null
    if (primary.length <= room) single = primary
    else if (bare.length <= room) single = bare
    else if (short.length <= room) single = short
    if (single === null) return next(e)

    return (
      <Box
        position="absolute"
        anchor="above"
        right={1.2}
        bottom={0.5}
        borderStyle="round"
        borderDimColor
        backgroundColor="userMessageBackground"
        paddingX="sm"
        gap="sm"
      >
        <Text tabular>{single}</Text>
      </Box>
    )
  })
}
