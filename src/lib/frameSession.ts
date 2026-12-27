import { createStore } from 'zustand/vanilla'
import type { HitInfo } from '../frame-runtime/hit'
import type {
  DocumentStamp,
  EditorMessage,
  FrameMessage,
  FrameRequestType,
  RuntimePortMessage,
} from '../frame-runtime/protocol'
import {
  askFrameWindow,
  finishFrameSettle,
  frameChanged,
  onFrameMessage,
  postToFrame,
  registerFrameWindow,
  unregisterFrameWindow,
  type AskFrame,
} from './frameBridge'
import type { TextFormatState } from './richText'

/**
 * An open frame's conversation with the runtime in its iframe (src/frame-runtime): one session per
 * mounted frame, outside React, which holds the private port, knows which document the iframe
 * shows, puts every question to it and keeps where the elements someone watches are.
 *
 * The document changes from both sides: the canvas posts what its store holds, the runtime sends
 * back what was edited in it. The session numbers the documents it posts, the runtime counts the
 * edits it sends, and every reply carries both (`DocumentStamp`). So an answer about an older
 * document shows itself, whenever it arrives, and `ask` puts the question again: a caller gets an
 * answer about the document the iframe has now, or null.
 */

/** A frame's document: the source the canvas stores and that with what the canvas supplies composed in. */
export interface FrameDocument {
  source: string
  html: string
  /** what was composed in: other component styles or token values make another document */
  shared: string
}

/** The canvas's side of a frame: its document there, and where its edits go. */
export interface FrameHost {
  /** the frame's document now, null once the canvas has no such frame */
  document: () => FrameDocument | null
  /** an agent is still writing it, a chunk at a time */
  streaming: () => boolean
  /** the document a source makes on this canvas */
  compose: (source: string) => FrameDocument
  /** the source of a document edited in the frame, and what it is saved as: a font it newly uses brings its link */
  read: (html: string) => { source: string; saved: string }
  save: (source: string, discrete: boolean) => void
  /** the caret is in the element at `selector`; `was` when a closing edit only gave its element another address */
  activated: (selector: string, was: string | null) => void
}

/** What the session hands on: keys, wheels, and a right-click in a text whose edit it ended. */
export type RelayedMessage = RuntimePortMessage | Extract<FrameMessage, { type: 'doop:context-menu' }>

/** Where an element is and how a selection is drawn on it, in design px. */
export type FrameBox = Pick<HitInfo, 'rect' | 'rotation' | 'box' | 'sizable' | 'locked'>

interface SessionState {
  /** the runtime runs and answers */
  ready: boolean
  /** the document in the iframe; null until the first one shows */
  shown: { source: string; scripted: boolean } | null
  /** the watched elements by selector, null for one the document has not got */
  boxes: Readonly<Record<string, FrameBox | null>>
  /** the margin the document wants drawn outside its box */
  bleed: number
  /** a text edit is open: the element the caret is in, until the runtime says it has left, and the
   *  formats its selection wears */
  editing: boolean
  active: string | null
  format: TextFormatState
}

const INITIAL: SessionState = {
  ready: false,
  shown: null,
  boxes: {},
  bleed: 0,
  editing: false,
  active: null,
  format: {},
}

/** A watched element, found or (all of it null) not in the document. */
interface Located {
  selector: string
  /** its own path, which a selector by id is not */
  path: string | null
  tag: string | null
  box: FrameBox | null
  /** the first answer since the watch began */
  first: boolean
}

/** What a turn is taken for: a newer one of the same kind ends the one before. */
type Lane = 'click' | 'hover' | 'edit' | 'menu' | 'link' | 'settle'

const POST_EVERY_MS = 150
const REPLY_TIMEOUT_MS = 2000
/** what an iframe can be asked to grow by */
const MAX_BLEED = 1024

/* The requests that only look at the document. They can be put again; every other one changes
   something, and is sent once. */
const QUESTIONS: ReadonlySet<FrameRequestType> = new Set<FrameRequestType>([
  'doop:inspect',
  'doop:inspect-layers',
  'doop:root-fill',
  'doop:computed',
  'doop:style-priority',
  'doop:probe',
  'doop:link-hit',
  'doop:enter-group',
  'doop:context-hit',
  'doop:drawing-hit',
  'doop:move-hit',
  'doop:placement-origin',
  'doop:layer-placement',
  'doop:move-target',
  'doop:path',
  'doop:image-crop-target',
  'doop:hover',
  'doop:measure',
  'doop:select',
  'doop:locate',
  'doop:proto-scan',
])

/** A document posted to the iframe. `source` and `shared` are those of the canvas's document it
 *  stands for, which a drag's temporary one is not. */
interface Posted {
  doc: number
  source: string | null
  shared: string
  showing: { source: string; scripted: boolean }
}
const NOTHING: Posted = { doc: 0, source: null, shared: '', showing: { source: '', scripted: false } }

export type FrameSession = ReturnType<typeof createFrameSession>

export function createFrameSession(frameId: string, host: FrameHost) {
  const state = createStore<SessionState>(() => INITIAL)
  let win: Window | null = null
  let port: MessagePort | null = null
  let cursor: string | null = null

  /* the document posted last, and whether the iframe has said it shows it */
  let posted = NOTHING
  let acknowledged = false
  let docs = 0
  /* when it was posted, or showed */
  let postedAt = 0
  let timer = 0
  /* the runtime's edits received, and what the last one was saved as */
  let edits = 0
  let own: { source: string; edit: number } | null = null
  /* a text edit just closed: what was typed last is still on its way here */
  let settling: Promise<void> | null = null

  const waiting = new Set<() => void>()
  const turns = new Map<Lane, AbortController>()
  const watchers = new Set<{
    selectors: readonly string[]
    open: Set<string>
    located?: (found: Located) => void
  }>()

  /** Take a lane: whoever had it has lost its turn, and hears no more answers. */
  function turn(lane: Lane): AbortSignal {
    cancel(lane)
    const next = new AbortController()
    turns.set(lane, next)
    return next.signal
  }
  function cancel(lane: Lane) {
    turns.get(lane)?.abort()
  }

  /* ---- the document ---- */

  function post(next: FrameDocument, standsFor = next, basis?: number) {
    if (!win) return
    window.clearTimeout(timer)
    postedAt = Date.now()
    const before = posted
    const doc = ++docs
    posted = {
      doc,
      source: standsFor.source,
      shared: standsFor.shared,
      showing: { source: next.source, scripted: /<script/i.test(next.html) },
    }
    acknowledged = false
    void askFrameWindow(win, 'doop:html', { html: next.html, doc, basis }).then((reply) => {
      /* the runtime has edited since, and kept its document: that edit's save is on its way */
      if (!reply?.outdated || posted.doc !== doc) return
      posted = { ...before, doc: reply.about?.doc ?? before.doc }
      show(before.showing)
    })
  }

  /** Post the canvas's document if the iframe has another. Not over a text edit, nor before the
   *  last words of one are saved. */
  function flush() {
    if (!win || state.getState().editing || settling) return
    const next = host.document()
    if (!next || (next.source === posted.source && next.shared === posted.shared)) return
    /* made from the runtime's own edit, it is not to undo one made there since */
    post(next, next, own?.source === next.source ? own.edit : undefined)
  }

  /** The canvas's document may have changed: post it, a stream's chunks a few times a second. The
   *  next one waits until the last one shows, or a slow frame would fall behind and every answer
   *  be about a document already out of date. */
  function update() {
    window.clearTimeout(timer)
    const wait = acknowledged ? POST_EVERY_MS : REPLY_TIMEOUT_MS
    timer = window.setTimeout(flush, Math.max(0, postedAt + wait - Date.now()))
  }

  function show(showing: Posted['showing']) {
    acknowledged = true
    state.setState({ shown: showing })
    for (const wake of [...waiting]) wake()
  }

  /** Until the iframe shows the document posted last, one still loading its first included; false when it does not by
   *  `until`. */
  function whenShown(until: number): Promise<boolean> {
    if (acknowledged) return Promise.resolve(true)
    return new Promise((resolve) => {
      const done = () => {
        window.clearTimeout(late)
        waiting.delete(done)
        resolve(acknowledged)
      }
      const late = window.setTimeout(done, until - Date.now())
      waiting.add(done)
    })
  }

  /** Have the iframe show the canvas's document, or `instead` until the canvas's changes (the copy
   *  a drag moves). True once it does. */
  function showDocument(instead?: string): Promise<boolean> {
    const current = host.document()
    if (!current || (instead !== undefined && !win)) return Promise.resolve(false)
    if (instead !== undefined) post(host.compose(instead), current)
    else {
      /* a temporary one stands in for it now */
      if (posted.source === current.source && posted.showing.source !== current.source)
        posted = { ...posted, source: null }
      flush()
    }
    return whenShown(Date.now() + REPLY_TIMEOUT_MS)
  }

  /** An edit made in the frame. The iframe has this document already. */
  function edited(html: string, discrete: boolean, about: DocumentStamp) {
    const { source, saved } = host.read(html)
    edits = about.edits
    own = { source: saved, edit: about.edits }
    /* made in an older document than the one on its way there, it is posted again over that one */
    if (about.doc === posted.doc) {
      posted = { ...posted, source, showing: { ...posted.showing, source } }
      show(posted.showing)
    }
    host.save(saved, discrete)
    measure()
    frameChanged(frameId)
  }

  /* ---- questions ---- */

  /** Ask the frame something, about the document the canvas has now. A question is answered about
   *  that one or not at all: null without a runtime, an answer in time, or the caller's turn.
   *  `peek` takes what the iframe shows as it is and gives up on an answer that is out of date
   *  already, for what is asked again on every change anyway. */
  const ask: AskFrame = async (type, payload, { turn, timeout = REPLY_TIMEOUT_MS, peek = false } = {}) => {
    const question = QUESTIONS.has(type)
    const until = Date.now() + timeout
    /* a frame still loading can tell once it shows its first document */
    if (!win && question && !peek) await whenShown(until)
    const from = win
    while (from && from === win && !turn?.aborted) {
      /* saves still to come are what a settle waits for: nothing is put over them. Nor does a
         question hurry a stream's next chunk: it is about what shows of the stream. */
      if (!peek && type !== 'doop:settle' && !(question && host.streaming())) flush()
      const reply = await askFrameWindow(from, type, payload, until - Date.now())
      if (!reply || from !== win || turn?.aborted) return null
      if (!question || (reply.about?.doc === posted.doc && reply.about.edits >= edits)) return reply
      if (peek || !(await whenShown(until))) return null
    }
    return null
  }

  /* ---- where elements are ---- */

  function place(selector: string, box: FrameBox | null) {
    const { boxes } = state.getState()
    if (JSON.stringify(boxes[selector]) !== JSON.stringify(box))
      state.setState({ boxes: { ...boxes, [selector]: box } })
  }

  /** Where an element is, from an answer that said so: its outline need not wait for the watch. */
  function note({ selector, rect, rotation, box, sizable, locked }: FrameBox & { selector: string }) {
    place(selector, { rect, rotation, box, sizable, locked })
  }

  async function locate(selector: string, peek: boolean) {
    const found = await ask('doop:locate', { selector }, { peek })
    if (!found) return
    const watching = [...watchers].filter((w) => w.selectors.includes(selector))
    if (!watching.length && selector !== state.getState().active) return
    const { path, tag, rect, rotation, sizable, locked } = found
    const box = rect && { rect, rotation, box: found.box ?? rect, sizable, locked }
    place(selector, box)
    for (const watcher of watching)
      watcher.located?.({ selector, path, tag, box, first: watcher.open.delete(selector) })
  }

  /** The document may have moved its elements: measure the watched ones again, and forget the others. */
  function measure() {
    const { boxes, active } = state.getState()
    const watched = new Set([...watchers].flatMap((w) => w.selectors))
    if (active) watched.add(active)
    if (Object.keys(boxes).some((selector) => !watched.has(selector)))
      state.setState({ boxes: Object.fromEntries(Object.entries(boxes).filter(([selector]) => watched.has(selector))) })
    for (const selector of watched) void locate(selector, true)
  }

  /** Keep where these elements are in `boxes`, through every change of the document; `located`
   *  hears each answer. */
  function watch(selectors: readonly string[], located?: (found: Located) => void): () => void {
    const watcher = { selectors, open: new Set(selectors), located }
    watchers.add(watcher)
    /* a frame still loading is measured once it shows its document */
    if (win) for (const selector of selectors) void locate(selector, false)
    return () => {
      watchers.delete(watcher)
    }
  }

  /* ---- editing text ---- */

  function startEdit(at: { x: number; y: number } | undefined, options: { caret: boolean; protectInstances: boolean }) {
    flush()
    state.setState({ editing: true })
    tell({ type: 'doop:edit', on: true, x: at?.x, y: at?.y, ...options })
  }

  function endEdit() {
    if (!state.getState().editing) return
    tell({ type: 'doop:edit', on: false })
    editEnded()
  }

  /* The runtime sends its last save before it answers `doop:settle`, both down the port: until
     then the canvas's copy is without it, and posted, would take the last words away. */
  function editEnded() {
    state.setState({ editing: false })
    if (!win) return
    const exit = turn('settle')
    settling = askFrameWindow(win, 'doop:settle', {}).then(() => {
      if (exit.aborted) return
      settling = null
      update()
    })
  }

  /* ---- what the runtime says ---- */

  let relay: (message: RelayedMessage) => void = () => {}

  /* Once per iframe: the ready signal arrives before the design's HTML, so only the runtime can be
     listening for the port. A later one may be a design script's. */
  function start(from: Window) {
    if (port) return
    win = from
    const channel = new MessageChannel()
    port = channel.port1
    port.onmessage = (ev: MessageEvent<RuntimePortMessage>) => hearPort(ev.data)
    postToFrame(from, { type: 'doop:runtime-port' }, [channel.port2])
    state.setState({ ready: true })
    registerFrameWindow(frameId, from, { ask, show: showDocument })
    flush()
  }

  /* only the runtime holds the other end of the port */
  function hearPort(message: RuntimePortMessage) {
    if (message.event === 'edited') edited(message.html, message.discrete, message.about)
    else if (message.event !== 'settled') relay(message)
    else if (win && typeof message.reqId === 'number') finishFrameSettle(win, message.reqId)
  }

  function hear(message: FrameMessage, from: Window) {
    if ('about' in message && !acknowledged && posted.doc && message.about?.doc === posted.doc) {
      postedAt = Date.now()
      show(posted.showing)
      update()
    }
    switch (message.type) {
      case 'doop:frame-ready':
        return start(from)
      case 'doop:frame-updated':
        return measure()
      case 'doop:bleed-want': {
        const px = Number(message.px)
        return state.setState({ bleed: Number.isFinite(px) ? Math.min(MAX_BLEED, Math.max(0, px)) : 0 })
      }
      case 'doop:edit-esc':
        return editEnded()
      case 'doop:context-menu':
        /* it ended the edit: the menu is for the text as it was left */
        return void settled().then(() => relay(message))
      case 'doop:text-state':
        return state.setState({ format: message.state ?? {} })
      case 'doop:active': {
        const { hit } = message
        const { editing, active } = state.getState()
        if (hit) note(hit)
        if (active === (hit?.selector ?? null)) return
        state.setState({ active: hit?.selector ?? null, format: {} })
        /* Closing an edit can give the text another tag, which the runtime says after the editor has closed it: no
           reason to take back what was picked since. */
        if (hit) host.activated(hit.selector, editing ? null : active)
      }
    }
  }

  /** Talk to the runtime in `from()`'s window until the returned function is called. */
  function connect(from: () => Window | null | undefined, relayed: typeof relay): () => void {
    relay = relayed
    const off = onFrameMessage(from, (message) => {
      const source = from()
      if (source) hear(message, source)
    })
    return () => {
      off()
      if (win) unregisterFrameWindow(frameId, win)
      port?.close()
      win = port = cursor = own = settling = null
      posted = NOTHING
      acknowledged = false
      edits = 0
      window.clearTimeout(timer)
      for (const lane of turns.keys()) cancel(lane)
      for (const wake of [...waiting]) wake()
      state.setState(INITIAL)
    }
  }

  /** Tell the runtime something it does not answer. */
  function tell(message: EditorMessage) {
    postToFrame(win, message)
  }
  /** Once what a closed text edit typed last has been saved. */
  function settled(): Promise<void> {
    return settling ?? Promise.resolve()
  }

  return {
    state,
    connect,
    update,
    ask,
    tell,
    turn,
    cancel,
    show: showDocument,
    watch,
    measure,
    note,
    startEdit,
    endEdit,
    /** the canvas tool's cursor, worn over the document */
    setCursor(next: string) {
      if (!win || next === cursor) return
      cursor = next
      tell({ type: 'doop:cursor', cursor })
    },
  }
}
