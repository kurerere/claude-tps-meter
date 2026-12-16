/** One answered model request of the current turn, measured as the status line does. */
export type StepRate = {
  /** The request's position in the turn, from 0. */
  index: number
  /** Output tokens the response reported. */
  tokens: number
  /** Decode window in milliseconds: first output (thinking start; request start without thinking) to response end. */
  windowMs: number
  /** Decode speed in tok/s; null when the window is too short or the speed out of range. */
  rate: number | null
  /** Time to the first thinking token in milliseconds; null when the response had no thinking. */
  ttftMs: number | null
}

/** The live estimate for the request in flight. */
export type LiveRate = {
  /** `${turnId}:${index}` of the request the estimate belongs to. */
  id: string
  /** Estimated decode speed so far in tok/s; null before the first output token. */
  rate: number | null
  /** Time to the first thinking token in milliseconds; null before it arrives or without thinking. */
  ttftMs: number | null
}

/** What the meter holds for the current turn. */
export type TpsSnapshot = {
  /** Answered requests of the current turn, main conversation only. */
  steps: StepRate[]
  /** The request in flight, or null when none streams. */
  live: LiveRate | null
}

declare module 'claude-code' {
  interface PluginState {
    'tps-meter': { snapshot: Shaped<TpsSnapshot> }
  }
}
