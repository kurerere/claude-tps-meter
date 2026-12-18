import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const SPINNER = {
  plugin: 'tps-meter',
  component: 'Spinner',
  props: {
    word: 'Working',
    message: null,
    suffix: '…',
    mode: 'responding',
  },
} as const

const PLACED = {
  plugin: 'tps-meter',
  component: 'Placed',
  props: {
    id: 'turn-t1',
    plugin: 'tps-meter',
  },
} as const

type StepScript = {
  thinkAt: number
  endAt: number
  thinking: string
  text: string
  output: number
}

function usage(output: number) {
  return {
    input_tokens: 10,
    output_tokens: output,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    model: 'test-model',
  }
}

function registerPlaces(on: On) {
  const placed: string[] = []
  on('ui.place', (_, e) => {
    placed.push(e.id)
    return { value: { isPlaced: true, requestId: e.id } }
  })
  return placed
}

function stepHook(clock: ReturnType<typeof mock.clock>, script: StepScript[]) {
  let calls = 0
  return async function* (_: unknown, e: { turnId: string; index: number }) {
    const step = script[calls++]
    if (step === undefined) throw new Error('unexpected step')
    await clock.sleep(step.thinkAt)
    yield { kind: 'thinking' as const, index: 0, text: step.thinking }
    await clock.sleep(step.endAt - step.thinkAt)
    yield { kind: 'text' as const, index: 0, text: step.text }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: step.text,
      toolUses: [],
      stopReason: 'end_turn' as const,
      usage: usage(step.output),
    }
  }
}

async function drainStep(
  stream: AsyncIterable<unknown> & { result: Promise<unknown> },
) {
  return (async () => {
    for await (const _chunk of stream) {
      // drain
    }
    return await stream.result
  })()
}

test('a step shows the live estimate in the spinner, then the placed row keeps the turn average and TTFT', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  const placed = registerPlaces(on)

  const script: StepScript[] = [
    { thinkAt: 1000, endAt: 3000, thinking: 'thinking...', text: 'answer', output: 900 },
  ]
  on('turn.step', stepHook(clock, script))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const spinner = await $.ui.mount({ ...SPINNER, surface: 'desktop' })

  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  const done = drainStep(stream)
  await clock.settle()

  expect(await spinner.keepsBeneath()).toBe(true)
  expect(await spinner.find({ type: 'Text', text: /tok\/s/ })).toBeUndefined()

  await clock.advance(1000)
  await clock.advance(1000)
  expect((await spinner.find({ type: 'Text', text: 'Working…' }))?.text).toBe('Working…')
  expect((await spinner.find({ type: 'Text', text: '~3 tok/s' }))?.text).toBe('~3 tok/s')
  expect((await spinner.find({ type: 'Text', text: 'TTFT: 1.0s' }))?.text).toBe('TTFT: 1.0s')
  expect(await spinner.keepsBeneath()).toBe(false)

  await clock.advance(1000)
  await done
  await $.turn.complete({
    answer: 'answer',
    durationMs: 3000,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
  })
  expect(placed).toEqual(['turn-t1'])
  await spinner.unmount()

  const row = await $.ui.mount({ ...PLACED, surface: 'desktop' })
  expect((await row.findAll({ type: 'Text' })).map(item => item.text)).toEqual([
    'avg 450 tok/s',
    'TTFT: 1.0s',
  ])
  await row.unmount()
})

test('the turn average spans its steps and its placed row carries the last step TTFT', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  const placed = registerPlaces(on)

  const script: StepScript[] = [
    { thinkAt: 1000, endAt: 3000, thinking: 'a'.repeat(40), text: 'done', output: 900 },
    { thinkAt: 2000, endAt: 4000, thinking: 'b'.repeat(40), text: 'more', output: 1200 },
  ]
  on('turn.step', stepHook(clock, script))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })

  async function runStep(index: number, advances: number[]) {
    const stream = $.turn.step({ turnId: 't1', index, model: 'test-model', messageCount: 1 })
    const done = drainStep(stream)
    await clock.settle()
    for (const ms of advances) await clock.advance(ms)
    await done
  }

  await runStep(0, [1000, 2000])
  await runStep(1, [2000, 2000])
  await $.turn.complete({
    answer: 'done',
    durationMs: 4000,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
  })
  expect(placed).toEqual(['turn-t1'])

  const row = await $.ui.mount({ ...PLACED, surface: 'desktop' })
  expect((await row.findAll({ type: 'Text' })).map(item => item.text)).toEqual([
    'avg 525 tok/s',
    'TTFT: 2.0s',
  ])
  await row.unmount()
})

test('a burst shorter than the status line window is dropped and places no row', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  const placed = registerPlaces(on)
  on('turn.step', async function* (_, e) {
    await clock.sleep(50)
    yield { kind: 'thinking', index: 0, text: 'quick' }
    await clock.sleep(70)
    yield { kind: 'text', index: 0, text: 'done' }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'done',
      toolUses: [],
      stopReason: 'end_turn',
      usage: usage(100),
    }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const spinner = await $.ui.mount({ ...SPINNER, surface: 'desktop' })

  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  const done = drainStep(stream)
  await clock.settle()
  await clock.advance(50)
  await clock.advance(70)
  await done
  await $.turn.complete({
    answer: 'done',
    durationMs: 120,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
  })

  expect(placed).toEqual([])
  expect(await spinner.find({ type: 'Text', text: /tok\/s/ })).toBeUndefined()
  expect(await spinner.keepsBeneath()).toBe(true)
  await spinner.unmount()

  const row = await $.ui.mount({ ...PLACED, surface: 'desktop' })
  expect(await row.find({ type: 'Text' })).toBeUndefined()
  expect(await row.keepsBeneath()).toBe(true)
  await row.unmount()
})

test('each finished turn keeps its own reading for its placed row, and a new prompt starts over', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  const placed = registerPlaces(on)

  const script: StepScript[] = [
    { thinkAt: 1000, endAt: 3000, thinking: 'thinking', text: 'done', output: 900 },
    { thinkAt: 1000, endAt: 2000, thinking: 'thinking', text: 'done', output: 1200 },
  ]
  on('turn.step', stepHook(clock, script))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const s1 = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  const d1 = drainStep(s1)
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(2000)
  await d1
  await $.turn.complete({
    answer: 'done',
    durationMs: 3000,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
  })

  await $.prompt.submit({ text: 'next', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'next', turnId: 't2' })
  const firstRow = await $.ui.mount({ ...PLACED, surface: 'desktop' })
  expect((await firstRow.findAll({ type: 'Text' })).map(item => item.text)).toEqual([
    'avg 450 tok/s',
    'TTFT: 1.0s',
  ])
  await firstRow.unmount()

  const s2 = $.turn.step({ turnId: 't2', index: 0, model: 'test-model', messageCount: 1 })
  const d2 = drainStep(s2)
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(1000)
  await d2
  await $.turn.complete({
    answer: 'done',
    durationMs: 2000,
    isAborted: false,
    turnId: 't2',
    reason: 'answer',
  })
  expect(placed).toEqual(['turn-t1', 'turn-t2'])

  const secondRow = await $.ui.mount({
    ...PLACED,
    surface: 'desktop',
    props: { ...PLACED.props, id: 'turn-t2' },
  })
  expect((await secondRow.findAll({ type: 'Text' })).map(item => item.text)).toEqual([
    'avg 1.2k tok/s',
    'TTFT: 1.0s',
  ])
  await secondRow.unmount()

  const stillFirst = await $.ui.mount({ ...PLACED, surface: 'desktop' })
  expect((await stillFirst.findAll({ type: 'Text' })).map(item => item.text)).toEqual([
    'avg 450 tok/s',
    'TTFT: 1.0s',
  ])
  await stillFirst.unmount()
})

test('draws only on the desktop surface', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  registerPlaces(on)
  const script: StepScript[] = [
    { thinkAt: 1000, endAt: 3000, thinking: 'thinking', text: 'done', output: 900 },
  ]
  on('turn.step', stepHook(clock, script))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  const done = drainStep(stream)
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(2000)
  await done
  await $.turn.complete({
    answer: 'done',
    durationMs: 3000,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
  })

  const terminalSpinner = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  expect(await terminalSpinner.find({ type: 'Text' })).toBeUndefined()
  expect(await terminalSpinner.keepsBeneath()).toBe(true)
  await terminalSpinner.unmount()

  const terminalRow = await $.ui.mount({ ...PLACED, surface: 'terminal' })
  expect(await terminalRow.find({ type: 'Text' })).toBeUndefined()
  expect(await terminalRow.keepsBeneath()).toBe(true)
  await terminalRow.unmount()
})

test("another plugin's placed row and an unknown id pass through", async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  registerPlaces(on)
  const script: StepScript[] = [
    { thinkAt: 1000, endAt: 3000, thinking: 'thinking', text: 'done', output: 900 },
  ]
  on('turn.step', stepHook(clock, script))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  const done = drainStep(stream)
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(2000)
  await done
  await $.turn.complete({
    answer: 'done',
    durationMs: 3000,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
  })

  const other = await $.ui.mount({
    ...PLACED,
    surface: 'desktop',
    props: { ...PLACED.props, plugin: 'other-plugin' },
  })
  expect(await other.find({ type: 'Text' })).toBeUndefined()
  expect(await other.keepsBeneath()).toBe(true)
  await other.unmount()

  const unknown = await $.ui.mount({
    ...PLACED,
    surface: 'desktop',
    props: { ...PLACED.props, id: 'turn-missing' },
  })
  expect(await unknown.find({ type: 'Text' })).toBeUndefined()
  expect(await unknown.keepsBeneath()).toBe(true)
  await unknown.unmount()
})

test('a subagent step is passed through and not counted', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const placed = registerPlaces(on)
  on('turn.step', async function* (_, e) {
    await clock.sleep(1000)
    yield { kind: 'thinking', index: 0, text: 'thinking' }
    await clock.sleep(2000)
    yield { kind: 'text', index: 0, text: 'done' }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'done',
      toolUses: [],
      stopReason: 'end_turn',
      usage: usage(900),
    }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const spinner = await $.ui.mount({ ...SPINNER, surface: 'desktop' })

  const stream = $.turn.step({
    turnId: 't1',
    index: 0,
    model: 'test-model',
    messageCount: 1,
    agentId: 'sub1',
  })
  const chunks: unknown[] = []
  const done = (async () => {
    for await (const chunk of stream) chunks.push(chunk)
  })()
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(2000)
  await done

  expect(chunks).toHaveLength(2)
  expect(placed).toEqual([])
  expect(await spinner.find({ type: 'Text', text: /tok\/s/ })).toBeUndefined()
  expect(await spinner.keepsBeneath()).toBe(true)
  await spinner.unmount()
})
