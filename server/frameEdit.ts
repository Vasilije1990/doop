import { repairEscapedHtml } from '../shared/escapedHtml.ts'
import { checkFrameHtmlCommand, refusesUnclosed, type FrameHtmlCommand } from '../shared/frameCommands.ts'
import { refusalOf } from '../shared/frameMetaCommands.ts'
import { newInlineData } from '../shared/inlineData.ts'
import type { Actor, Canvas, Frame } from '../shared/types.ts'
import { runFrameHtml, type PreparedEdit } from './actions/frames.ts'
import { memoryStreams } from './actions/playback.ts'
import { answered } from './frameChange/answers.ts'
import { changeFrames } from './frameChange/change.ts'
import type { EditInput } from './frameChange/editFrame.ts'
import { isLarge } from './frameChange/size.ts'
import { mapAtHand } from './frameMaps.ts'
import { editAgentFrame, patchFrame } from './framePatch.ts'
import { frameSnapshots } from './frameSnapshot.ts'
import { store } from './store.ts'
import { noteCanvas } from './workBudget.ts'
import { toResult, type DocumentResult } from './writeAnswers.ts'

/**
 * Commands that write a frame's document (shared/frameCommands.ts), run on this server. Of a small frame the command
 * works its document out itself. Of a large one it is handed the document: made here where little changes, from what
 * does (server/framePatch.ts), else on a worker (server/frameChange/), and there again when the canvas changed
 * meanwhile.
 */

export function writeDocument(
  canvasId: string,
  command: FrameHtmlCommand,
  actor: Actor,
  {
    commit = (write) => write(),
    overtaken,
  }: {
    /** around the write itself, in the step that makes it */
    commit?: (write: () => DocumentResult) => DocumentResult
    /** throws where the write must not be made over a newer frame */
    overtaken?: () => void
  } = {},
): DocumentResult | Promise<DocumentResult> {
  checkFrameHtmlCommand(command)
  const run = (edit?: PreparedEdit) => commit(() => toResult(runFrameHtml(canvasId, command, actor, edit)))
  const { type, frameId, by } = command
  const canvas = store.getCanvas(canvasId)
  const frame = type === 'create-frame' ? undefined : store.getFrame(frameId)
  const change = changeOf(command)
  if (!canvas || !change || (type !== 'create-frame' && !frame)) return run()
  if (!isLarge(canvas, frame, 'find' in change ? [change.find, change.replace] : [change.incoming])) return run()
  noteCanvas(canvasId)
  /* also throws for a write that must wait for another agent's stream */
  const refuseUnclosed = () =>
    refusesUnclosed(memoryStreams, command, Date.now(), type === 'write-frame' && command.replace)
  const patched = frame && mapAtHand(frame) && patchedEdit(canvas, frame, change, by, refuseUnclosed())
  if (patched) return run(patched)
  return changeFrames<'editFrame', DocumentResult>({
    canvasId,
    frameId: frame?.id,
    job: 'editFrame',
    lane: 'keepInline' in command && command.keepInline ? 'editor' : 'agent',
    input: (basis) => ({
      canvasId,
      frameId: basis.frame?.id ?? '',
      document: basis.frame ? frameSnapshots()(basis.frame) : { html: '' },
      by,
      change,
      refuseUnclosed: refuseUnclosed(),
      defs: basis.defs,
      supplies: basis.supplies,
    }),
    complete: ({ needs }, input) => needs && answered(input, needs),
    commit({ edited }) {
      if (!edited) throw new Error('A frame edit was committed before it was complete')
      return edited.ok ? run(edited) : { ok: false, refusal: refusalOf(edited) }
    },
    gone: () => undefined,
    overtaken,
  })
}

/** What the command asks of the document; undefined for one that leaves it alone, and for a new blank frame. */
function changeOf(command: FrameHtmlCommand): EditInput['change'] | undefined {
  switch (command.type) {
    case 'create-frame':
      return command.input.html ? { incoming: command.input.html, inline: command.inline } : undefined
    case 'write-frame':
      return command.patch.html === undefined ? undefined : { incoming: command.patch.html, inline: command.inline }
    case 'edit-frame-html':
      return { find: command.find, replace: command.replace }
  }
}

/** The write prepared from what it changes, where that is little of the frame. */
function patchedEdit(
  canvas: Canvas,
  frame: Frame,
  change: EditInput['change'],
  by: string,
  refuseUnclosed: boolean,
): PreparedEdit | undefined {
  const incoming = 'find' in change ? editAgentFrame(frame, change.find, change.replace) : change.incoming
  if (incoming === undefined) return undefined
  /* whether the frame held it already takes every form of the frame to tell */
  if ('incoming' in change && change.inline && newInlineData(incoming).length) return undefined
  const patched = patchFrame(canvas, frame, repairEscapedHtml(incoming), by, { refuseUnclosed })
  return patched && { saved: [], ...patched }
}
