import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Frame } from '../../../shared/types'
import type { NamedText, TextMarkup } from '../../frame-runtime/protocol'
import { withUsedFonts } from '../../lib/customFonts'
import { editorSession } from '../../lib/editorSession'
import { noteFrameDocument, requestFrame, shownDocument } from '../../lib/frameBridge'
import { frameSource, useComposedFrame } from '../../lib/frameCompose'
import { commitFrameEdit } from '../../lib/frameMutations'
import { useStore } from '../../lib/store'
import { isTextEdited, nameText, noteShown, saveText, showsAlready, takesDocument } from '../../lib/textEdits'
import { isTemporaryFrame } from './frameDuplicate'
import type { useFrameEditSession } from './useFrameEditing'
import { useFrameRuntime } from './useFrameRuntime'

/** Re-render the iframe at most every `ms` — keeps streaming chunk updates smooth. */
function useThrottledValue<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  const last = useRef(0)
  useEffect(() => {
    const wait = Math.max(0, last.current + ms - Date.now())
    const t = window.setTimeout(() => {
      last.current = Date.now()
      setV(value)
    }, wait)
    return () => window.clearTimeout(t)
  }, [value, ms])
  return v
}

interface FrameDocumentOptions {
  frame: Frame
  layoutZoom: number
  iframeRef: React.RefObject<HTMLIFrameElement | null>
  surfaceRef: React.RefObject<HTMLDivElement | null>
  streaming: boolean
  session: ReturnType<typeof useFrameEditSession>
}

/** Keep posted documents and locally serialized edits in the same sequence. */
export function useFrameDocument({
  frame,
  layoutZoom,
  iframeRef,
  surfaceRef,
  streaming,
  session,
}: FrameDocumentOptions) {
  const html = useThrottledValue(frame.html, 150)
  /* the store holds the frame's source: the canvas's component stylesheets and token
     values are composed in here, so they follow the store with no frame update */
  const { html: composed, shared } = useComposedFrame(html, { partial: streaming })
  const localHtml = useRef<string | null>(null)
  /* what the canvas supplied to the document the runtime shows (`shared` of its last post) */
  const shownShared = useRef<string | null>(null)
  // A posted document is not ready for hit testing until the iframe has
  // acknowledged it. Inline edits already live there and set this on save.
  const htmlRequest = useRef(0)
  const [runtimeDocument, setRuntimeDocument] = useState<{ html: string; request: number } | null>(null)
  /* the markup the document last showed, superseded posts included */
  const [shownHtml, setShownHtml] = useState<string | null>(null)
  // The next batch can arrive before Chrome has even started these iframes.
  // Count only first loads, and release the slot on a page switch too.
  const starting = shownHtml === null
  useLayoutEffect(() => {
    if (!starting) return
    const { startingFrames } = editorSession()
    startingFrames.set(frame.id, performance.now())
    return () => {
      startingFrames.delete(frame.id)
    }
  }, [frame.id, starting])
  /* the saved source of the runtime's last edit when the save changed it (a
     hosted font's link added), and which edit it was built from: sent back
     in, the runtime takes it only if it has made no edit since */
  const savedEdit = useRef<{ html: string; edit: number } | null>(null)
  /* the last edit heard of from the runtime, which counts them */
  const lastEdit = useRef(0)
  /* goes up when the frame has to be shown again though it has not changed */
  const [again, setAgain] = useState(0)
  function showAgain() {
    localHtml.current = null
    setAgain((times) => times + 1)
  }

  /* The runtime made this document itself. Echoing it through the HTML throttle can overwrite a newer style edit still
     waiting to save. */
  function noteOwnDocument(html: string) {
    localHtml.current = html
    setRuntimeDocument({ html, request: ++htmlRequest.current })
    setShownHtml(html)
    noteFrameDocument(frame.id, html)
  }

  /* The frame's HTML after an edit of the runtime's, and the document it shows. They differ where the saved one brought
     a newly used font along (its @font-face, a hosted one's stylesheet link) or says what others changed meanwhile: the
     post effect then sends it back in. */
  function noteSaved(html: string, shown: string | undefined, edit: number | null) {
    if (shown !== undefined) noteOwnDocument(shown)
    savedEdit.current = html !== shown && edit !== null ? { html, edit } : null
  }

  function noteNamed({ edit, ...text }: NamedText) {
    lastEdit.current = edit
    const shown = isTemporaryFrame(frame.id) ? undefined : nameText(frame.id, text)
    if (shown !== undefined) noteOwnDocument(shown)
  }

  /* serialized edits stream out of the iframe; save through the human path */
  function saveEdited(serialized: string, discrete: boolean, edit: number | null, text?: TextMarkup) {
    if (edit !== null) lastEdit.current = edit
    if (isTemporaryFrame(frame.id)) return
    const saved = text ? saveText(frame.id, text, discrete) : 'whole'
    if (!saved) return showAgain()
    if (saved !== 'whole') return noteSaved(saved.html, saved.shown, edit)
    /* the runtime's document carries what was composed into it (component stylesheets,
         token values): the store, the undo history and the server get its source */
    const edited = frameSource(serialized)
    if (!takesDocument(frame.id, edited)) return showAgain()
    const html = withUsedFonts(edited)
    noteSaved(html, edited, edit)
    const before = useStore.getState().canvas?.frames.find((f) => f.id === frame.id)?.html
    if (before !== undefined) commitFrameEdit(frame.id, { html: before }, { html }, discrete)
  }

  const runtime = useFrameRuntime({
    frame,
    layoutZoom,
    iframeRef,
    surfaceRef,
    onEdit: saveEdited,
    onTextNamed: noteNamed,
    onReady() {
      // The new document counts edits from zero again.
      savedEdit.current = null
      lastEdit.current = 0
    },
  })
  const { runtimeReady } = runtime
  const { editing, suspendPost } = session
  /* a script in the document it shows, a component's framework script included */
  const editable = !!frame.html && !streaming && !/<script/i.test(composed)
  /* a document that cannot be edited is shown once the text edit is over */
  const held = suspendPost || (editing && !editable)
  useEffect(() => {
    if (!runtimeReady || held || html !== frame.html) return
    /* This render is behind the frame: effects run in a later task than their render, and
       the runtime's next edit can be saved in between. `localHtml` is that newer edit's by
       now, so the check below would take this document for someone else's and post it,
       putting the older document back over the edit in the runtime (and a later edit, made
       on that, would save without it). The render that follows has the frame as it is. */
    const live = useStore.getState().canvas?.frames.find((f) => f.id === frame.id)
    if (live && live.html !== frame.html) return
    const current = shared === shownShared.current
    /* the runtime made this document itself (an edit) and still shows it, and the canvas's styles in it are current */
    if (current && html === localHtml.current && html === shownDocument(frame.id)) return
    /* During a text edit all that was heard of from the runtime is in the frame by now, or is not saved. The saves of
       the text itself are read back all the time and change nothing there. */
    const inEdit = isTextEdited(frame.id)
    const basis = inEdit ? lastEdit.current : savedEdit.current?.html === html ? savedEdit.current.edit : undefined
    const isShown = current && showsAlready(frame.id, html)
    savedEdit.current = null
    localHtml.current = null
    shownShared.current = shared
    const request = ++htmlRequest.current
    noteFrameDocument(frame.id, null)
    let cancelled = false
    let retry: number | undefined
    const reply = isShown ? Promise.resolve({}) : requestFrame(frame.id, 'doop:html', { html: composed, basis })
    void reply.then((answer: { outdated?: true } | null) => {
      if (!answer) return
      /* The runtime has edited since. Outside a text edit that edit's save comes back instead. */
      if (answer.outdated) {
        if (inEdit && !cancelled) retry = window.setTimeout(showAgain, 150)
        return
      }
      /* the runtime shows documents in the order they were posted: a crop
         being dragged follows each one, even one a newer post overtakes */
      setShownHtml(html)
      noteShown(frame.id, html, lastEdit.current !== basis)
      if (request !== htmlRequest.current) return
      /* the runtime shows it whether or not this effect is still current */
      noteFrameDocument(frame.id, html)
      if (!cancelled) setRuntimeDocument({ html, request })
    })
    return () => {
      cancelled = true
      window.clearTimeout(retry)
    }
  }, [runtimeReady, html, composed, shared, frame.html, frame.id, held, again])

  // The same HTML can be posted twice. A hit test must wait for the latest acknowledgement.
  const isDocumentCurrent = useCallback(
    (source: string) => runtimeDocument?.html === source && runtimeDocument.request === htmlRequest.current,
    [runtimeDocument],
  )

  return { ...runtime, html, composed, editable, shownHtml, runtimeDocument, isDocumentCurrent }
}
