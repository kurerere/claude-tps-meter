import { expect, mock, test } from 'claude-code/testing'

const BESIDE = {
  plugin: 'tps-meter',
  component: 'BesidePrompt',
  props: {
    maxColumns: 0,
    floatRows: 4,
    floatColumns: 80,
    isWorking: true,
    view: {},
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

function drain(stream: AsyncIterable<unknown> & { result: Promise<unknown> }) {
  return (async () => {
    for await (const chunk of stream) void chunk
    return await stream.result
  })()
}

test('a step shows the live estimate in a floating capsule, then the turn average and TTFT', async ($, on) => {
  const clock = mock.clock(on, { now: 1000 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', stepHook(clock, [
    { thinkAt: 1000, endAt: 3000, thinking: 'thinking...', text: 'answer', output: 900 },
  ]))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount({ ...BESIDE, surface: 'desktop' })

  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  const done = drain(stream)
  await clock.settle()
  expect(await ui.keepsBeneath()).toBe(true)

  await clock.advance(1000)
  await clock.advance(1000)
  expect((await ui.findAll({ type: 'Text' })).map(row => row.text)).toEqual([
    '~3 tok/s',
    'TTFT: 1.0s',
  ])
  expect((await ui.findAll({ type: 'Box' })).find(box => box.props.position === 'absolute')?.props).toMatchObject({
    anchor: 'above',
    right: 1.2,
    bottom: 0.5,
    borderStyle: 'round',
    borderDimColor: true,
    backgroundColor: 'userMessageBackground',
    paddingX: 'sm',
    gap: 'sm',
  })
  expect(await ui.keepsBeneath()).toBe(false)

  await clock.advance(1000)
  await done
  expect((await ui.findAll({ type: 'Text' })).map(row => row.text)).toEqual([
    'avg 450 tok/s',
    'TTFT: 1.0s',
  ])
  expect(await ui.find({ type: 'Text', text: /^~/ })).toBeUndefined()
  await ui.unmount()
})

test('the turn average spans its steps and TTFT is the last step', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', stepHook(clock, [
    { thinkAt: 1000, endAt: 3000, thinking: 'a'.repeat(40), text: 'done', output: 900 },
    { thinkAt: 2000, endAt: 4000, thinking: 'b'.repeat(40), text: 'more', output: 1200 },
  ]))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount({ ...BESIDE, surface: 'desktop' })

  async function runStep(index: number, advances: number[]) {
    const stream = $.turn.step({ turnId: 't1', index, model: 'test-model', messageCount: 1 })
    const done = drain(stream)
    await clock.settle()
    for (const ms of advances) await clock.advance(ms)
    await done
  }

  await runStep(0, [1000, 2000])
  expect((await ui.find({ type: 'Text', text: 'avg 450 tok/s' }))?.text).toBe('avg 450 tok/s')

  await runStep(1, [2000, 2000])
  expect((await ui.findAll({ type: 'Text' })).map(row => row.text)).toEqual([
    'avg 525 tok/s',
    'TTFT: 2.0s',
  ])
  await ui.unmount()
})

test('a burst shorter than the status line window is dropped', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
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
  const ui = await $.ui.mount({ ...BESIDE, surface: 'desktop' })

  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  const done = drain(stream)
  await clock.settle()
  await clock.advance(50)
  await clock.advance(70)
  await done

  expect(await ui.find({ type: 'Text' })).toBeUndefined()
  expect(await ui.keepsBeneath()).toBe(true)
  await ui.unmount()
})

test('a narrow floating capsule degrades to shorter readings, too narrow draws nothing, and a new prompt starts over', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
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
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  const done = drain(stream)
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(2000)
  await done

  const mountAt = (floatColumns: number) =>
    $.ui.mount({
      ...BESIDE,
      surface: 'desktop',
      props: { ...BESIDE.props, floatColumns },
    })

  const full = await mountAt(40)
  expect((await full.findAll({ type: 'Text' })).map(row => row.text)).toEqual([
    'avg 450 tok/s',
    'TTFT: 1.0s',
  ])
  await full.unmount()

  const primaryOnly = await mountAt(25)
  expect((await primaryOnly.findAll({ type: 'Text' })).map(row => row.text)).toEqual([
    'avg 450 tok/s',
  ])
  await primaryOnly.unmount()

  const bare = await mountAt(15)
  expect((await bare.findAll({ type: 'Text' })).map(row => row.text)).toEqual(['450 tok/s'])
  await bare.unmount()

  const short = await mountAt(12)
  expect((await short.findAll({ type: 'Text' })).map(row => row.text)).toEqual(['450 t/s'])
  await short.unmount()

  const none = await mountAt(10)
  expect(await none.find({ type: 'Text' })).toBeUndefined()
  expect(await none.keepsBeneath()).toBe(true)
  await none.unmount()

  const live = await $.ui.mount({ ...BESIDE, surface: 'desktop' })
  expect((await live.find({ type: 'Text', text: 'avg 450 tok/s' }))?.text).toBe('avg 450 tok/s')
  await $.prompt.submit({ text: 'next', wait: false, origin: { kind: 'composer' } })
  expect(await live.find({ type: 'Text' })).toBeUndefined()
  expect(await live.keepsBeneath()).toBe(true)
  await live.unmount()
})

test('the turn average stays once the turn ends', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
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
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const idle = { ...BESIDE.props, isWorking: false }
  const working = { ...BESIDE.props, isWorking: true }
  const ui = await $.ui.mount({ ...BESIDE, surface: 'desktop', props: idle })
  expect(await ui.find({ type: 'Text' })).toBeUndefined()

  await ui.redraw(working)
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  const done = drain(stream)
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(2000)
  await done
  expect((await ui.find({ type: 'Text', text: 'avg 450 tok/s' }))?.text).toBe('avg 450 tok/s')

  await $.turn.complete({
    answer: 'done',
    durationMs: 3000,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
  })
  await ui.redraw(idle)
  expect((await ui.find({ type: 'Text', text: 'avg 450 tok/s' }))?.text).toBe('avg 450 tok/s')
  await ui.unmount()
})

test('a narrow capsule shortens a thousands reading to fit', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    await clock.sleep(1000)
    yield { kind: 'thinking', index: 0, text: 'thinking' }
    await clock.sleep(1000)
    yield { kind: 'text', index: 0, text: 'done' }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'done',
      toolUses: [],
      stopReason: 'end_turn',
      usage: usage(1200),
    }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  const done = drain(stream)
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(1000)
  await done

  const full = await $.ui.mount({ ...BESIDE, surface: 'desktop' })
  expect((await full.findAll({ type: 'Text' })).map(row => row.text)).toEqual([
    'avg 1.2k tok/s',
    'TTFT: 1.0s',
  ])
  await full.unmount()

  const bare = await $.ui.mount({
    ...BESIDE,
    surface: 'desktop',
    props: { ...BESIDE.props, floatColumns: 18 },
  })
  expect((await bare.findAll({ type: 'Text' })).map(row => row.text)).toEqual(['1.2k tok/s'])
  await bare.unmount()

  const short = await $.ui.mount({
    ...BESIDE,
    surface: 'desktop',
    props: { ...BESIDE.props, floatColumns: 14 },
  })
  expect((await short.findAll({ type: 'Text' })).map(row => row.text)).toEqual(['1.2k t/s'])
  await short.unmount()

  const none = await $.ui.mount({
    ...BESIDE,
    surface: 'desktop',
    props: { ...BESIDE.props, floatColumns: 12 },
  })
  expect(await none.find({ type: 'Text' })).toBeUndefined()
  expect(await none.keepsBeneath()).toBe(true)
  await none.unmount()
})

test('draws only on the desktop surface', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', stepHook(clock, [
    { thinkAt: 1000, endAt: 3000, thinking: 'thinking', text: 'done', output: 900 },
  ]))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  const done = drain(stream)
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(2000)
  await done

  const terminal = await $.ui.mount({ ...BESIDE, surface: 'terminal' })
  expect(await terminal.find({ type: 'Text' })).toBeUndefined()
  expect(await terminal.keepsBeneath()).toBe(true)
  await terminal.unmount()
})

test('a subagent step is passed through and not counted', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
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
  const ui = await $.ui.mount({ ...BESIDE, surface: 'desktop' })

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
  expect(await ui.find({ type: 'Text', text: /tok\/s/ })).toBeUndefined()
  expect(await ui.keepsBeneath()).toBe(true)
  await ui.unmount()
})

test('the live estimate counts non-ascii text by code point', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    await clock.sleep(1000)
    yield { kind: 'thinking', index: 0, text: '你好世界你好世界你好世界你好😀😀😀😀😀😀😀' }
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
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount({ ...BESIDE, surface: 'desktop' })

  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'test-model', messageCount: 1 })
  const done = (async () => {
    for await (const _chunk of stream) {
      // drain
    }
    return await stream.result
  })()
  await clock.settle()

  // The thinking chunk is 21 non-ascii code points -> 15 estimated tokens.
  // The last tick before t=2000 ran at a 950ms window: 15 / 0.95 ~= 16 tok/s.
  await clock.advance(1000)
  await clock.advance(1000)
  expect((await ui.find({ type: 'Text', text: '~16 tok/s' }))?.text).toBe('~16 tok/s')
  expect((await ui.find({ type: 'Text', text: 'TTFT: 1.0s' }))?.text).toBe('TTFT: 1.0s')

  await clock.advance(1000)
  await done
  expect((await ui.find({ type: 'Text', text: 'avg 450 tok/s' }))?.text).toBe('avg 450 tok/s')
  await ui.unmount()
})
