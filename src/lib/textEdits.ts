import { newInlineData } from '../../shared/inlineData'
import type { NamedText, TextMarkup } from '../frame-runtime/protocol'
import { errorMessage } from './api'
import { withUsedFonts } from './customFonts'
import { beginMutation } from './editorMutation'
import { saveElement, type ElementSave, type FrameElement } from './elementSaves'
import { dropElementSteps, recordElement } from './history'
import { isConflict } from './history/entries'
import { t } from './i18n'
import { rewriteElement, sameBody, sameDocument, sameText, stampElement } from './layers'
import { useStore } from './store'
import { rereadFrame, sendWs } from './ws'

/* Typing in a frame's text. The text is saved by itself, by its `data-doop-id`, so what others change in the rest of
   the frame meanwhile stays, and the frame's runtime shows it around the open text (showDocument in
   src/frame-runtime/edit.ts). A text without an id is given one as it is opened. The runtime says where it stands in the
   document it shows, which means nothing once the frame here is another: the text is then not looked for by anything
   else, and not saved. */

interface OpenText extends FrameElement {
  /** what its runtime last said it says */
  said?: string
  /** where it got its id, for a redo (src/lib/history/entries.ts) */
  named?: { selector: string; html: string }
  /** the frame has no such text: nothing more of it is saved */
  lost?: boolean
}

/** The text edit open in a frame, over once its last save has come from the runtime. */
interface TextEdit {
  /** the document the runtime shows, as far as it has said */
  shown: string
  /** the version the frame's HTML here was read at */
  readAt: number
  text?: OpenText
  /** its last save has been answered */
  saved: Promise<unknown>
  /** the edits begun and not over yet: one can begin while the last save of the one before is on its way */
  open: number
}
const edits = new Map<string, TextEdit>()

const heldFrame = (frameId: string) => useStore.getState().canvas?.frames.find((frame) => frame.id === frameId)

/** Somebody else's version of the frame is on its way here. */
const isUnread = (frameId: string) => !!useStore.getState().pendingFrames[frameId]

/** the frame the server was last told somebody types in here: no agent redesigns it meanwhile (server/frameRewrite.ts) */
let typingIn: string | null = null
function sayTyping(frameId: string | null) {
  typingIn = frameId
  sendWs({ type: 'typing', frameId })
}

/** A text edit begins in the frame, whose runtime shows it as it is here. Returns what to call once it is over and its
 *  last save has come from the runtime. */
export function beginTextEdit(frameId: string): () => void {
  const { html = '', updatedAt = 0 } = heldFrame(frameId) ?? {}
  const edit = edits.get(frameId) ?? { shown: html, readAt: updatedAt, saved: Promise.resolve(), open: 0 }
  edits.set(frameId, Object.assign(edit, { shown: html, readAt: updatedAt, open: edit.open + 1 }))
  sayTyping(frameId)
  let over = false
  return () => {
    if (over) return
    over = true
    if (--edit.open) return
    edits.delete(frameId)
    void edit.saved.then(() => {
      if (typingIn === frameId && !edits.has(frameId)) sayTyping(null)
    })
  }
}

/** Whether text is edited in the frame. */
export const isTextEdited = (frameId: string) => edits.has(frameId)

/** Whether the runtime shows this document in a text edit already, however it is written. */
export function showsAlready(frameId: string, html: string): boolean {
  const edit = edits.get(frameId)
  return !!edit && sameDocument(edit.shown, html)
}

/** The runtime shows this document in a text edit now, with the open text as it was there, if it has said `more` of it
 *  since the document was made. */
export function noteShown(frameId: string, html: string, more: boolean) {
  const edit = edits.get(frameId)
  if (!edit) return
  const { text } = edit
  const kept = more && text?.said !== undefined && rewriteElement(html, text.id, text.said)
  edit.shown = typeof kept === 'object' ? kept.html : html
  if (isUnread(frameId) || heldFrame(frameId)?.html !== html) return
  noteRead(edit, frameId)
  /* the runtime has closed it, or it is there again */
  if (text?.lost) edit.text = undefined
}

function noteRead(edit: TextEdit, frameId: string) {
  if (!isUnread(frameId)) edit.readAt = heldFrame(frameId)?.updatedAt ?? edit.readAt
}

/** The runtime has given the text just opened this id. Returns the document it shows. */
export function nameText(frameId: string, { id, selector }: Pick<NamedText, 'id' | 'selector'>): string | undefined {
  const edit = edits.get(frameId)
  const frame = heldFrame(frameId)
  if (!edit || !frame) return
  const text: OpenText = { frameId, id }
  edit.text = text
  const named = sameBody(edit.shown, frame.html) ? stampElement(frame.html, selector, id) : null
  edit.shown = stampElement(edit.shown, selector, id) ?? edit.shown
  if (named === null) lose(text)
  else {
    noteRead(edit, frameId)
    text.unnamed = { selector, version: edit.readAt }
    text.named = { selector, html: frame.html }
    useStore.getState().patchFrameLocal(frameId, { html: named })
    save(edit, text)
  }
  return edit.shown
}

/** Whether a file is written out in the markup, such as an image dragged in from another page. */
const holdsFile = (markup: string) => newInlineData(markup).length > 0

/** A text says something else now. Returns the frame's HTML with it, and the document shown with it where that is known;
 *  `whole` when it can only be saved with its document, and undefined when it is not saved. */
export function saveText(
  frameId: string,
  { id, html: markup, was }: TextMarkup,
  discrete: boolean,
): { html: string; shown?: string } | 'whole' | undefined {
  const frame = heldFrame(frameId)
  if (!frame) return
  /* a busy runtime can say it after its edit counts as over */
  const edit = edits.get(frameId)
  if (edit) sayTyping(frameId)
  const text: OpenText = edit?.text?.id === id ? edit.text : { frameId, id }
  text.said = markup
  const change = rewriteElement(frame.html, id, markup)
  /* markup the browser reads as something else, such as a link inside a link */
  if (change === 'malformed') return 'whole'
  /* The server puts an address in place of a file (server/frameAssets.ts): an undo of this text alone would not find it
     as it was sent. */
  if (typeof change === 'object' && (holdsFile(change.before) || holdsFile(change.after))) return 'whole'
  let shown: string | undefined
  if (edit) {
    edit.text = text
    const there = edit.shown === frame.html ? change : rewriteElement(edit.shown, id, markup)
    if (typeof there === 'object') shown = edit.shown = there.html
  }
  if (text.lost) return void tellUnsaved()
  if (change === 'gone') {
    /* the server says whether it is */
    save(edit, text, { html: markup })
    return { html: frame.html, shown }
  }
  const { before, after } = change
  if (sameText(before, after)) return { html: frame.html, shown }
  if (!sameText(was, before)) tellReplaced()
  const html = withUsedFonts(change.html)
  recordElement({ frameId, elementId: id, before, after, named: text.named }, discrete)
  useStore.getState().patchFrameLocal(frameId, { html })
  save(edit, text, { html: after, was: before })
  return { html, shown }
}

/** The runtime has changed its document, which now says `changed`. Whether that may be saved whole: during a text edit
 *  the frame can say more by now than the document it was made from, and saving it would take that out again. */
export function takesDocument(frameId: string, changed: string): boolean {
  const edit = edits.get(frameId)
  const frame = heldFrame(frameId)
  if (!edit || !frame) return true
  sayTyping(frameId)
  const madeFrom = edit.shown
  edit.shown = changed
  /* a font just chosen is linked in the frame before it is in the document shown */
  const isFrame = () => sameDocument(madeFrom, frame.html) || sameDocument(withUsedFonts(madeFrom), frame.html)
  if (!isUnread(frameId) && isFrame()) return true
  tellUnsaved()
  return false
}

function save(edit: TextEdit | undefined, text: OpenText, change?: Omit<ElementSave, 'replaced'>) {
  const mutation = beginMutation()
  const stillHere = (tell: () => void) => mutation.current() && tell()
  const saved = saveElement(text, change && { ...change, replaced: () => stillHere(tellReplaced) }).catch(
    (error: unknown) => {
      if (!isConflict(error)) throw error
      stillHere(() => {
        rereadFrame(text.frameId)
        lose(text)
        if (change) tellUnsaved()
      })
    },
  )
  if (edit) edit.saved = saved.catch(() => {})
  mutation.submit(saved, { failure: (error) => errorMessage(error, t('inspector.saveFailed')) })
}

function lose(text: OpenText) {
  text.lost = true
  dropElementSteps(text.frameId, text.id)
}

const tellUnsaved = () => useStore.getState().pushNotice(t('stage.editNotSaved'))
const tellReplaced = () => useStore.getState().pushNotice(t('stage.textReplaced'))
