import { agentKeyOf } from '../shared/agentIdentity.ts'
import type { Actor, Frame } from '../shared/types.ts'

/**
 * When a frame's HTML last changed, and by whom: what an agent's rewrite of the whole frame is checked against
 * (server/frameRewrite.ts). `updatedAt` cannot say it, as moving, renaming or approving a frame advances it too.
 *
 * Kept in memory beside the frame, by `store.updateFrame`. Where nothing is kept (the frame was only just loaded, or was
 * written around the store), its HTML counts as somebody's work of the version it is at: an agent may then have to read
 * a frame again that had only moved, and never overwrites what it has not seen.
 */
interface Content {
  /** the frame's version when this was noted; it says nothing of the frame at another */
  at: number
  /** the version that brought the HTML it has */
  version: number
  /** who wrote that, by name */
  writer: string
  /** who alone has changed the HTML since version `since` (`authorOf`) */
  author?: string
  since: number
}

/** Who changed a frame's HTML. */
export interface ContentWriter {
  writer: string
  author?: string
}

const contents = new WeakMap<Frame, Content>()

export function contentOf(frame: Frame): Content {
  const kept = contents.get(frame)
  if (kept?.at === frame.updatedAt) return kept
  const { updatedAt, updatedBy } = frame
  return { at: updatedAt, version: updatedAt, writer: updatedBy, since: updatedAt }
}

/** The frame has gone from what it held `before` to its present version, its HTML changed by `change` or left as it was. */
export function noteContent(frame: Frame, before: Content, change?: ContentWriter) {
  const at = frame.updatedAt
  /* what anybody adds to their own work they have seen; what they change of somebody else's they need not have */
  const since = change?.author !== undefined && change.author === before.author ? before.since : before.version
  contents.set(frame, change ? { ...change, at, version: at, since } : { ...before, at })
}

/** A frame an agent has just made holds nothing that agent has not seen. */
export function noteMadeBy(frame: Frame, actor: Actor) {
  if (actor.kind !== 'agent') return
  const at = frame.updatedAt
  contents.set(frame, { at, version: at, writer: actor.name, author: authorOf(actor), since: 0 })
}

/** An agent has replaced all that the frame held at `version`: nothing of anybody else's is left in it. */
export function noteReplacedBy(frame: Frame, actor: Actor, version: number) {
  const content = contentOf(frame)
  if (content.author === authorOf(actor) && content.since <= version) contents.set(frame, { ...content, since: 0 })
}

/** Who knows a write for their own: an agent by its key, a person by the page they edit in. */
export function authorOf(actor: Actor): string | undefined {
  if (actor.kind === 'agent') return agentKeyOf(actor)
  return actor.tab && `tab ${actor.tab}`
}

/** Is all that the frame's HTML holds in what was read of the frame at `version` (0 when it was not read), or written by
 *  `author` alone since? */
export function hasSeen(frame: Frame, version: number, author?: string): boolean {
  const content = contentOf(frame)
  const earliest = author !== undefined && author === content.author ? content.since : content.version
  /* a frame was never at a version past its own: this one is another frame's */
  return version >= earliest && version <= frame.updatedAt
}
