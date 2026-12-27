// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HitInfo } from '../src/frame-runtime/hit'
import type { DocumentStamp, EditorMessage, FrameMessage, RuntimePortMessage } from '../src/frame-runtime/protocol'
import { requestFrame, showFrameDocument } from '../src/lib/frameBridge'
import { createFrameSession, type FrameHost } from '../src/lib/frameSession'

/* An open frame's session against a runtime played by the test: what it posts, in which order, and which of the
   runtime's answers still count. */

type Sent<T extends EditorMessage['type']> = Extract<EditorMessage, { type: T }> & { reqId: number }

const disconnects: (() => void)[] = []
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  for (const disconnect of disconnects.splice(0)) disconnect()
  vi.useRealTimers()
})

const element = (selector: string, x = 0): HitInfo => ({
  selector,
  elementId: undefined,
  tag: 'div',
  text: '',
  snippet: '',
  rect: { x, y: 0, width: 10, height: 10 },
  sizable: true,
  rotation: 0,
  box: { width: 10, height: 10 },
  locked: false,
})

/** A session on a canvas whose frame holds `source`, and the runtime in its iframe. */
function open(source = 'first') {
  const canvas = { source, streaming: false, saves: [] as string[], activated: [] as [string, string | null][] }
  /* a source that uses a button is composed with the button's styles */
  const documentOf = (from: string) => ({
    source: from,
    html: `<main>${from}</main>`,
    shared: from.includes('button') ? 'its styles' : '',
  })
  const host: FrameHost = {
    document: () => documentOf(canvas.source),
    streaming: () => canvas.streaming,
    compose: documentOf,
    read: (html) => ({ source: html, saved: html }),
    save: (saved) => {
      canvas.saves.push(saved)
      canvas.source = saved
    },
    activated: (...picked) => canvas.activated.push(picked),
  }

  const sent: EditorMessage[] = []
  let port: MessagePort | null = null
  const win = {
    postMessage(message: EditorMessage, _target: string, transfer?: MessagePort[]) {
      sent.push(message)
      if (message.type === 'doop:runtime-port') port ??= transfer![0]!
    },
  } as unknown as Window
  const say = (message: FrameMessage) =>
    window.dispatchEvent(new MessageEvent('message', { data: message, source: win }))

  const session = createFrameSession('frame', host)
  const relayed = vi.fn()
  disconnects.push(session.connect(() => win, relayed))

  /** every message of this type the runtime was sent, in order */
  const all = <T extends EditorMessage['type']>(type: T) => sent.filter((m) => m.type === type) as Sent<T>[]
  const last = <T extends EditorMessage['type']>(type: T) => all(type).at(-1)!
  return {
    canvas,
    session,
    relayed,
    say,
    all,
    last,
    boot: () => say({ type: 'doop:frame-ready' }),
    /** render the document posted last, as the runtime says it has */
    render(about: DocumentStamp = { doc: last('doop:html').doc!, edits: 0 }) {
      say({ type: 'doop:frame-updated' })
      say({ type: 'doop:html-result', reqId: last('doop:html').reqId, about })
    },
    /** answer the `n`th hit test asked */
    hit: (n: number, selector: string | null, about: DocumentStamp) =>
      say({
        type: 'doop:probe-result',
        reqId: all('doop:probe')[n]!.reqId,
        about,
        hit: selector === null ? null : element(selector),
      }),
    /** say something down the runtime's port, which only it holds */
    async send(message: RuntimePortMessage) {
      port!.postMessage(message)
      vi.useRealTimers()
      await new Promise((resolve) => setTimeout(resolve, 5))
      vi.useFakeTimers()
    },
  }
}

const at = { x: 1, y: 1, grouped: true, selected: [] }

/** What a promise has come to by now: `pending` until it settles. */
async function outcome<T>(promise: Promise<T>): Promise<T | 'pending'> {
  await vi.advanceTimersByTimeAsync(0)
  return Promise.race([promise, Promise.resolve('pending' as const)])
}

it('gives every question its own answer, in whatever order they come', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  const first = frame.session.ask('doop:probe', at)
  const second = frame.session.ask('doop:probe', at)
  frame.hit(1, '#second', { doc: 1, edits: 0 })
  expect(await outcome(first)).toBe('pending')
  frame.hit(0, '#first', { doc: 1, edits: 0 })
  expect((await first)?.hit?.selector).toBe('#first')
  expect((await second)?.hit?.selector).toBe('#second')
})

it('asks again once the frame shows the new document, when the answer is about an older one', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  const asked = frame.session.ask('doop:probe', at)
  frame.canvas.source = 'second'
  frame.session.update()
  await vi.advanceTimersByTimeAsync(150)
  expect(frame.last('doop:html')).toMatchObject({ html: '<main>second</main>', doc: 2 })
  frame.hit(0, '#old', { doc: 1, edits: 0 })
  expect(await outcome(asked)).toBe('pending')
  expect(frame.all('doop:probe')).toHaveLength(1)
  frame.render()
  await vi.advanceTimersByTimeAsync(0)
  frame.hit(1, '#new', { doc: 2, edits: 0 })
  expect((await asked)?.hit?.selector).toBe('#new')
})

it('posts what the canvas has changed to before a question about it', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  frame.canvas.source = 'second'
  void frame.session.ask('doop:probe', at)
  expect(frame.last('doop:html')).toMatchObject({ html: '<main>second</main>', doc: 2 })
  expect(frame.all('doop:probe')).toHaveLength(1)
})

it('takes no answer from before an edit the frame has already sent', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  const asked = frame.session.ask('doop:probe', at)
  await frame.send({ event: 'edited', html: 'typed', discrete: true, about: { doc: 1, edits: 1 } })
  frame.hit(0, '#before', { doc: 1, edits: 0 })
  expect(await outcome(asked)).toBe('pending')
  frame.hit(1, '#after', { doc: 1, edits: 1 })
  expect((await asked)?.hit?.selector).toBe('#after')
})

it('gives up on an outdated answer when it was only asked for a look', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  frame.canvas.source = 'second'
  const asked = frame.session.ask('doop:probe', at, { peek: true })
  expect(frame.all('doop:html')).toHaveLength(1)
  void frame.session.show()
  frame.hit(0, '#old', { doc: 1, edits: 0 })
  expect(await asked).toBeNull()
  expect(frame.all('doop:probe')).toHaveLength(1)
})

it('sends what changes the document once, whatever it was made in', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  const styled = frame.session.ask('doop:style', { selector: '#a', styles: { color: 'red' }, uniformText: false })
  frame.canvas.source = 'second'
  void frame.session.show()
  frame.say({
    type: 'doop:style-result',
    reqId: frame.last('doop:style').reqId,
    about: { doc: 1, edits: 0 },
    ok: true,
    info: null,
  })
  expect(await styled).toMatchObject({ info: null })
  expect(frame.all('doop:style')).toHaveLength(1)
})

it('answers nothing once the frame is unmounted', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  const asked = frame.session.ask('doop:probe', at)
  const shown = frame.session.show('copy')
  const { reqId } = frame.last('doop:probe')
  disconnects.pop()!()
  frame.say({ type: 'doop:probe-result', reqId, about: { doc: 1, edits: 0 }, hit: element('#late') })
  expect(await asked).toBeNull()
  expect(await shown).toBe(false)
  expect(await requestFrame('frame', 'doop:probe', at)).toBeNull()
  expect(frame.session.state.getState()).toMatchObject({ ready: false, shown: null, boxes: {} })
})

it('answers nothing when the runtime does not', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  const asked = frame.session.ask('doop:probe', at)
  await vi.advanceTimersByTimeAsync(1999)
  expect(await outcome(asked)).toBe('pending')
  await vi.advanceTimersByTimeAsync(1)
  expect(await asked).toBeNull()
})

it('answers nothing when the newer document never shows', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  frame.canvas.source = 'second'
  const asked = frame.session.ask('doop:probe', at)
  frame.hit(0, '#old', { doc: 1, edits: 0 })
  await vi.advanceTimersByTimeAsync(2000)
  expect(await asked).toBeNull()
})

it('hears the last to ask in a turn alone', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  const first = frame.session.ask('doop:probe', at, { turn: frame.session.turn('click') })
  const other = frame.session.ask('doop:probe', at, { turn: frame.session.turn('hover') })
  const second = frame.session.ask('doop:probe', at, { turn: frame.session.turn('click') })
  for (const n of [0, 1, 2]) frame.hit(n, `#${n}`, { doc: 1, edits: 0 })
  expect(await first).toBeNull()
  expect((await other)?.hit?.selector).toBe('#1')
  expect((await second)?.hit?.selector).toBe('#2')
})

it('waits for a frame still loading its first document', async () => {
  const frame = open()
  const shown = frame.session.show()
  expect(await outcome(shown)).toBe('pending')
  frame.boot()
  frame.render()
  expect(await shown).toBe(true)
  expect(await showFrameDocument('frame')).toBe(true)
})

it('puts a question to a frame still loading once it shows its first document', async () => {
  const frame = open()
  const asked = frame.session.ask('doop:probe', at)
  expect(await outcome(asked)).toBe('pending')
  frame.boot()
  expect(frame.all('doop:probe')).toHaveLength(0)
  frame.render()
  await vi.advanceTimersByTimeAsync(0)
  frame.hit(0, '#a', { doc: 1, edits: 0 })
  expect((await asked)?.hit?.selector).toBe('#a')
})

it("shows a temporary document until the canvas's own is asked for", async () => {
  const frame = open()
  frame.boot()
  frame.render()
  const copy = frame.session.show('copy with a button')
  frame.render()
  expect(await copy).toBe(true)
  frame.session.update()
  await vi.advanceTimersByTimeAsync(200)
  expect(frame.last('doop:html').html).toBe('<main>copy with a button</main>')
  const back = frame.session.show()
  expect(frame.last('doop:html').html).toBe('<main>first</main>')
  frame.render()
  expect(await back).toBe(true)
})

it('sends a stream on a few times a second', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  for (let i = 0; i < 30; i++) {
    frame.canvas.source = `chunk ${i}`
    frame.session.update()
    await vi.advanceTimersByTimeAsync(10)
    frame.render()
  }
  expect(frame.all('doop:html').length).toBeLessThanOrEqual(3)
  await vi.advanceTimersByTimeAsync(150)
  expect(frame.last('doop:html').html).toBe('<main>chunk 29</main>')
})

it('has a stream wait for a slow frame, which can be asked about what shows of it', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  frame.canvas.streaming = true
  const chunk = async (source: string) => {
    frame.canvas.source = source
    frame.session.update()
    await vi.advanceTimersByTimeAsync(200)
  }
  await chunk('one')
  await chunk('one two')
  const asked = frame.session.ask('doop:probe', at)
  await chunk('one two three')
  expect(frame.all('doop:html')).toHaveLength(2)
  frame.render()
  frame.hit(0, '#a', { doc: 2, edits: 0 })
  expect((await asked)?.hit?.selector).toBe('#a')
  await vi.advanceTimersByTimeAsync(150)
  expect(frame.last('doop:html')).toMatchObject({ html: '<main>one two three</main>', doc: 3 })
})

it('makes a change in the newest chunk of a stream, which its save would undo otherwise', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  frame.canvas.streaming = true
  frame.canvas.source = 'one'
  void frame.session.ask('doop:style', { selector: '#a', styles: { color: 'red' }, uniformText: false })
  expect(frame.last('doop:html')).toMatchObject({ html: '<main>one</main>', doc: 2 })
  expect(frame.all('doop:style')).toHaveLength(1)
})

it('goes on when the frame never says that a document shows', async () => {
  const frame = open()
  frame.boot()
  frame.canvas.source = 'second'
  frame.session.update()
  await vi.advanceTimersByTimeAsync(1999)
  expect(frame.all('doop:html')).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(frame.last('doop:html').html).toBe('<main>second</main>')
})

it("does not post the runtime's own edit back to it", async () => {
  const frame = open()
  frame.boot()
  frame.render()
  await frame.send({ event: 'edited', html: 'typed', discrete: true, about: { doc: 1, edits: 1 } })
  expect(frame.canvas.saves).toEqual(['typed'])
  frame.session.update()
  await vi.advanceTimersByTimeAsync(200)
  expect(await frame.session.show()).toBe(true)
  expect(frame.all('doop:html')).toHaveLength(1)
  expect(frame.session.state.getState().shown?.source).toBe('typed')
})

it('posts an edit again over a document that was on its way when it was made', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  frame.canvas.source = 'theirs'
  void frame.session.show()
  await frame.send({ event: 'edited', html: 'mine', discrete: true, about: { doc: 1, edits: 1 } })
  expect(frame.session.state.getState().shown?.source).toBe('first')
  frame.render({ doc: 2, edits: 1 })
  frame.session.update()
  await vi.advanceTimersByTimeAsync(200)
  expect(frame.last('doop:html')).toMatchObject({ html: '<main>mine</main>', doc: 3, basis: 1 })
})

it('goes on with the document the runtime kept when it refuses an outdated one', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  await frame.send({ event: 'edited', html: 'typed', discrete: true, about: { doc: 1, edits: 1 } })
  /* the save added something: it goes back in, unless the runtime has edited since */
  void frame.session.show('with a font')
  frame.say({
    type: 'doop:html-result',
    reqId: frame.last('doop:html').reqId,
    about: { doc: 1, edits: 2 },
    outdated: true,
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(frame.session.state.getState().shown?.source).toBe('typed')
  const asked = frame.session.ask('doop:probe', at)
  frame.hit(0, '#kept', { doc: 1, edits: 2 })
  expect((await asked)?.hit?.selector).toBe('#kept')
})

it('is told which document the runtime kept when it refuses two', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  void frame.session.show('with a font')
  void frame.session.show('with another')
  for (const { reqId } of frame.all('doop:html').slice(1)) {
    frame.say({ type: 'doop:html-result', reqId, about: { doc: 1, edits: 1 }, outdated: true })
    await vi.advanceTimersByTimeAsync(0)
  }
  const asked = frame.session.ask('doop:probe', at)
  frame.hit(0, '#kept', { doc: 1, edits: 1 })
  expect((await asked)?.hit?.selector).toBe('#kept')
})

it('posts nothing over a text edit, nor before its last words are saved', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  frame.session.startEdit(undefined, { caret: false, protectInstances: false })
  frame.canvas.source = 'theirs'
  frame.session.update()
  await vi.advanceTimersByTimeAsync(200)
  frame.session.endEdit()
  frame.session.update()
  await vi.advanceTimersByTimeAsync(200)
  expect(frame.all('doop:html')).toHaveLength(1)
  await frame.send({ event: 'edited', html: 'last words', discrete: false, about: { doc: 1, edits: 1 } })
  await frame.send({ event: 'settled', reqId: frame.last('doop:settle').reqId })
  await vi.advanceTimersByTimeAsync(200)
  expect(frame.canvas.saves).toEqual(['last words'])
  expect(frame.all('doop:html')).toHaveLength(1)
})

it('keeps its line to the runtime when a script in the design says it is ready', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  frame.boot()
  expect(frame.all('doop:runtime-port')).toHaveLength(1)
  expect(frame.all('doop:html')).toHaveLength(1)
  await frame.send({ event: 'edited', html: 'typed', discrete: true, about: { doc: 1, edits: 1 } })
  expect(frame.canvas.saves).toEqual(['typed'])
})

it('measures the watched elements again after every change, and forgets the others', async () => {
  const frame = open()
  const found = vi.fn()
  const unwatch = frame.session.watch(['#a'], found)
  frame.boot()
  frame.render()
  const locate = (n: number, x: number | null, doc: number) => {
    const { box, rotation, sizable, locked, rect } = element('#a', x ?? 0)
    frame.say({
      type: 'doop:locate-result',
      reqId: frame.all('doop:locate')[n]!.reqId,
      about: { doc, edits: 0 },
      selector: '#a',
      path: x === null ? null : 'body > div',
      tag: x === null ? null : 'div',
      rect: x === null ? null : rect,
      box,
      rotation,
      sizable,
      locked,
    })
    return vi.advanceTimersByTimeAsync(0)
  }
  const boxes = () => frame.session.state.getState().boxes
  await locate(0, 5, 1)
  expect(boxes()['#a']?.rect.x).toBe(5)
  expect(found).toHaveBeenLastCalledWith(expect.objectContaining({ path: 'body > div', first: true }))

  frame.canvas.source = 'second'
  void frame.session.show()
  frame.render()
  await locate(1, null, 2)
  expect(boxes()).toEqual({ '#a': null })
  expect(found).toHaveBeenLastCalledWith(expect.objectContaining({ path: null, box: null, first: false }))

  unwatch()
  frame.session.measure()
  expect(boxes()).toEqual({})
  expect(frame.all('doop:locate')).toHaveLength(2)
})

it('picks the text the caret goes to, and once closed only its own again', async () => {
  const frame = open()
  frame.boot()
  frame.render()
  frame.session.startEdit({ x: 1, y: 1 }, { caret: true, protectInstances: false })
  frame.say({ type: 'doop:active', hit: element('h1') })
  frame.say({ type: 'doop:active', hit: element('h1', 5) })
  expect(frame.canvas.activated).toEqual([['h1', null]])
  expect(frame.session.state.getState()).toMatchObject({ active: 'h1', boxes: { h1: { rect: { x: 5 } } } })
  frame.session.endEdit()
  frame.say({ type: 'doop:active', hit: element('h2') })
  expect(frame.canvas.activated).toEqual([
    ['h1', null],
    ['h2', 'h1'],
  ])
  frame.say({ type: 'doop:active', hit: null })
  expect(frame.session.state.getState().active).toBeNull()
})
