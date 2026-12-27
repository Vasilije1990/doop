import type { FrameFields } from '../../shared/frameFields.ts'
import type { FrameMap } from '../../shared/frameMap.ts'
import type { Actor, Frame } from '../../shared/types.ts'
import { noteRefsUnknown } from '../actorRefs.ts'
import { frameMeta, htmlLoaded } from '../frameHtml.ts'
import { keepFrameMap } from '../frameMaps.ts'
import { afterCommit } from '../journal.ts'
import { store } from '../store.ts'
import * as thumbs from '../thumbs.ts'
import { broadcast } from './effects.ts'
import { frameForViewers, isFrameStreaming, rewindReveal, sharedSpan } from './playback.ts'

/** What a command left of a frame, here or in the canvas's actor. */
export interface FrameWrite {
  fields: FrameFields
  /** its document, where the command wrote it */
  html?: string
  map?: FrameMap
  /** the canvas's actor wrote its document, which is not in memory; with what it replaced, where that is known */
  unread?: { replaced?: string }
}

export interface AnnotationFiling {
  actor: Actor
  /** the frame looks different for it (its tokens changed): the preview kept of it goes */
  restyled?: boolean
  /** the room is told later, by whoever files this */
  untold?: boolean
}

/** The room hears of a frame whose design stands, or whose document is not in memory. */
export function tellFrame(frame: Frame, actor: Actor) {
  const seen = htmlLoaded(frame) ? frameForViewers(frame) : (frameMeta(frame) as Frame)
  broadcast(frame.canvasId, { type: 'frame:updated', frame: seen, actor })
}

/** A frame marked up, its design edited by nobody (an element id stamped in, a token renamed): sign-off and author
 *  stand, and it is no version and no activity. */
export function fileAnnotation(frame: Frame, write: FrameWrite, { actor, restyled, untold }: AnnotationFiling) {
  const { fields, html, map, unread } = write
  /* read only where viewers are being shown the frame bit by bit: a large one is written out to be read */
  const shown = html !== undefined && isFrameStreaming(frame.id) ? frame.html : ''
  store.keepFrame(frame, fields, { html, annotation: true })
  if (map) keepFrameMap(frame, map)
  if (restyled) afterCommit(() => thumbs.purge(frame.id))
  /* its row is written without its document, so its asset refs are worked out from the document read back */
  if (unread) afterCommit(() => noteRefsUnknown(frame))
  const rewound = html !== undefined && rewindReveal(frame, () => sharedSpan(shown, html).prefix)
  if (!rewound && !untold) tellFrame(frame, actor)
}
