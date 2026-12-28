import { errorMessage } from './api'
import { reportEditFailure } from './editFailures'
import { useStore } from './store'

/* An edit that did not go through: the canvas's toast says so, and analytics hears of it (./editFailures.ts). */

export interface EditFailed {
  /** what the save was refused with, when it came to one */
  error?: unknown
  /** the frame it was made in */
  frameId?: string
  /** the canvas it was made on, where another can be open by now */
  canvasId?: string
  /** what the toast says, when that is neither `what` nor the server's words */
  says?: string
}

/** Tell the person that an edit did not go through, and report it. `what` is what could not be done, in words; where
 *  the server said why, the toast says that instead. */
export function tellEditFailed(what: string, failed: EditFailed = {}): void {
  const { error, says = error === undefined ? what : errorMessage(error, what) } = failed
  useStore.getState().pushNotice(says)
  noteEditFailed(what, failed, true)
}

/** Report an edit that did not go through without a notice from here: the person has left the canvas, nothing says so
 *  yet, or (`shown`) something else has told them. */
export function noteEditFailed(what: string, failed: EditFailed = {}, shown = false): void {
  const { canvas } = useStore.getState()
  const { error, frameId, canvasId = canvas?.id } = failed
  reportEditFailure({
    what,
    error,
    shown,
    ...(canvasId && { canvas_id: canvasId }),
    ...(frameId && { frame_id: frameId }),
    ...(frameId && canvas?.id === canvasId && { frame_here: !!canvas?.frames.some(({ id }) => id === frameId) }),
  })
}
