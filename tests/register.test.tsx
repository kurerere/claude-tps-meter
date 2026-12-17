import { expect, mock, test } from 'claude-code/testing'

const BESIDE = {
  plugin: 'tps-meter',
  component: 'BesidePrompt',
  props: {
    maxColumns: 30,
    floatRows: 0,
    floatColumns: 0,
    isWorking: true,
    view: {},
  },
} as const

type StepScript = {
  /** Wait before the thinking chunk, from the request start. */
  thinkAt: number
  /** Wait before the last chunk / response end, from the request start. */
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

test('a step shows the live estimate, then the turn average and TTFT the status line computes', async ($, on) => {
  const clock = mock.clock(on, { now: 1000 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))

  const script: StepScript[] = [
    { thinkAt: 1000, endAt: 3000, thinking: 'thinking...', text: 'answer', output: 900 },
  ]
  let calls = 0
  on('turn.step', async function* (_, e) {
    const step = script[calls++]
    if (step === undefined) throw new Error('unexpected step')
    await clock.sleep(step.thinkAt)
    yield { kind: 'thinking', index: 0, text: step.thinking }
    await clock.sleep(step.endAt - step.thinkAt)
    yield { kind: 'text', index: 0, text: step.text }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: step.text,
      toolUses: [],
      stopReason: 'end_turn',
      usage: usage(step.output),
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

  // t=2000: the first thinking token arrives; t=3000: the live estimate is ~3 tok/s.
  await clock.advance(1000)
  await clock.advance(1000)
  expect((await ui.find({ type: 'Text', text: '~3 tok/s' }))?.text).toBe('~3 tok/s')
  expect((await ui.find({ type: 'Text', text: 'TTFT: 1.0s' }))?.text).toBe('TTFT: 1.0s')

  // t=4000: the response ends. Window 2000ms, 900 tokens -> 450 tok/s.
  await clock.advance(1000)
  await done

  expect((await ui.find({ type: 'Text', text: 'avg 450 tok/s' }))?.text).toBe('avg 450 tok/s')
  expect((await ui.find({ type: 'Text', text: 'TTFT: 1.0s' }))?.text).toBe('TTFT: 1.0s')
  expect(await ui.find({ type: 'Text', text: /^~/ })).toBeUndefined()
  await ui.unmount()
})

test('the turn average spans its steps and TTFT is the last step', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))

  const script: StepScript[] = [
    { thinkAt: 1000, endAt: 3000, thinking: 'a'.repeat(40), text: 'done', output: 900 },
    { thinkAt: 2000, endAt: 4000, thinking: 'b'.repeat(40), text: 'more', output: 1200 },
  ]
  let calls = 0
  on('turn.step', async function* (_, e) {
    const step = script[calls++]
    if (step === undefined) throw new Error('unexpected step')
    await clock.sleep(step.thinkAt)
    yield { kind: 'thinking', index: 0, text: step.thinking }
    await clock.sleep(step.endAt - step.thinkAt)
    yield { kind: 'text', index: 0, text: step.text }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: step.text,
      toolUses: [],
      stopReason: 'end_turn',
      usage: usage(step.output),
    }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount({ ...BESIDE, surface: 'desktop' })

  async function runStep(index: number, advances: number[]) {
    const stream = $.turn.step({ turnId: 't1', index, model: 'test-model', messageCount: 1 })
    const done = (async () => {
      for await (const _chunk of stream) {
        // drain
      }
      return await stream.result
    })()
    await clock.settle()
    for (const ms of advances) await clock.advance(ms)
    return done
  }

  // Step 0: window 2000ms, 900 tokens -> 450 tok/s, TTFT 1000ms.
  await runStep(0, [1000, 2000])
  expect((await ui.find({ type: 'Text', text: 'avg 450 tok/s' }))?.text).toBe('avg 450 tok/s')

  // Step 1: window 2000ms, 1200 tokens -> 600 tok/s, TTFT 2000ms. Average 525.
  await runStep(1, [2000, 2000])
  expect((await ui.find({ type: 'Text', text: 'avg 525 tok/s' }))?.text).toBe('avg 525 tok/s')
  expect((await ui.find({ type: 'Text', text: 'TTFT: 2.0s' }))?.text).toBe('TTFT: 2.0s')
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
  const done = (async () => {
    for await (const _chunk of stream) {
      // drain
    }
    return await stream.result
  })()
  await clock.settle()
  await clock.advance(50)
  await clock.advance(70)
  await done

  expect(await ui.find({ type: 'Text', text: /tok\/s/ })).toBeUndefined()
  expect(await ui.keepsBeneath()).toBe(true)
  await ui.unmount()
})

test('a narrow gutter gets the bare reading, too narrow draws nothing, and a new prompt starts over', async ($, on) => {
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
  const done = (async () => {
    for await (const _chunk of stream) {
      // drain
    }
    return await stream.result
  })()
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(2000)
  await done

  const narrow = await $.ui.mount({
    ...BESIDE,
    surface: 'desktop',
    props: { ...BESIDE.props, maxColumns: 10 },
  })
  expect(await narrow.find({ type: 'Text' })).toMatchObject({ text: '450 tok/s' })
  await narrow.unmount()

  const five = await $.ui.mount({
    ...BESIDE,
    surface: 'desktop',
    props: { ...BESIDE.props, maxColumns: 5 },
  })
  expect((await five.findAll({ type: 'Text' })).map(row => row.text)).toEqual(['450', 'tok/s'])
  await five.unmount()

  const tiny = await $.ui.mount({
    ...BESIDE,
    surface: 'desktop',
    props: { ...BESIDE.props, maxColumns: 4 },
  })
  expect((await tiny.findAll({ type: 'Text' })).map(row => row.text)).toEqual(['450', 't/s'])
  await tiny.unmount()

  const none = await $.ui.mount({
    ...BESIDE,
    surface: 'desktop',
    props: { ...BESIDE.props, maxColumns: 2 },
  })
  expect(await none.find({ type: 'Text' })).toBeUndefined()
  expect(await none.keepsBeneath()).toBe(true)
  await none.unmount()

  const full = await $.ui.mount({ ...BESIDE, surface: 'desktop' })
  expect((await full.find({ type: 'Text', text: 'avg 450 tok/s' }))?.text).toBe('avg 450 tok/s')

  await $.prompt.submit({ text: 'next', wait: false, origin: { kind: 'composer' } })
  expect(await full.find({ type: 'Text', text: /tok\/s/ })).toBeUndefined()
  expect(await full.keepsBeneath()).toBe(true)
  await full.unmount()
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
  const done = (async () => {
    for await (const _chunk of stream) {
      // drain
    }
    return await stream.result
  })()
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(2000)
  await done
  expect((await ui.find({ type: 'Text', text: 'avg 450 tok/s' }))?.text).toBe('avg 450 tok/s')

  // The turn ends and the surface asks again with the idle props it asked
  // with before the turn.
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

test('a three-column gutter rounds thousands to fit', async ($, on) => {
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
  const done = (async () => {
    for await (const _chunk of stream) {
      // drain
    }
    return await stream.result
  })()
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(1000)
  await done

  const three = await $.ui.mount({
    ...BESIDE,
    surface: 'desktop',
    props: { ...BESIDE.props, maxColumns: 3, isWorking: false },
  })
  expect((await three.findAll({ type: 'Text' })).map(row => row.text)).toEqual(['1k', 't/s'])
  await three.unmount()
})

test('draws only on the desktop surface', async ($, on) => {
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
  const done = (async () => {
    for await (const _chunk of stream) {
      // drain
    }
    return await stream.result
  })()
  await clock.settle()
  await clock.advance(1000)
  await clock.advance(1000)
  await done

  const terminal = await $.ui.mount({
    ...BESIDE,
    surface: 'terminal',
    props: { ...BESIDE.props, isWorking: false },
  })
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
