import {
  defaultTreeAdapter,
  serialize,
  serializeOuter,
  type DefaultTreeAdapterTypes as Tree,
  type SerializerOptions,
} from 'parse5'
import { DOOP_ATTR } from './doopAttrs.ts'
import { elementsWithId, PARSE5, type StampParsers } from './elementIds.ts'

/**
 * One element of a frame given new markup, everything around it left as it is written: how a text someone types is
 * saved, so that it never carries along what the rest of the frame said when they began. The element is the one that
 * carries the id. When none does, nothing is changed: it is never looked for by its place, its tag or its words.
 */
export interface ElementChange {
  /** its `data-doop-id`, which it keeps whatever `html` says */
  element: string
  /** its whole markup, its own tag included */
  html: string
  /** the markup it must still have; left out, whatever it has is replaced */
  was?: string
}

/** Why an element was left as it is. */
export type ElementLeft =
  /** it reads as asked already: a save that was sent twice */
  | 'same'
  /** no element carries the id, or several do */
  | 'gone'
  /** it is not what `was` says any more */
  | 'changed'
  /** `html` is not one whole element where this one stands */
  | 'malformed'

export type ElementEdit = { ok: true; html: string } | { ok: false; left: ElementLeft }

const left = (why: ElementLeft): ElementEdit => ({ ok: false, left: why })

export function editElement(
  html: string,
  { element, html: markup, was }: ElementChange,
  parsers: StampParsers = PARSE5,
): ElementEdit {
  const doc = parsers.parse(html, { sourceCodeLocationInfo: true })
  const [found, another] = elementsWithId(doc, element)
  const parent = found?.parentNode
  const source = found?.sourceCodeLocation
  if (!found || another || !source?.startTag || !isInBody(parent)) return left('gone')

  const wanted = onlyElement(markup, parent, element, parsers)
  if (!wanted) return left('malformed')
  const [before, after] = [serializeOuter(found, FAITHFUL), serializeOuter(wanted, FAITHFUL)]
  if (before === after) return left('same')
  if (was !== undefined) {
    const expected = onlyElement(was, parent, element, parsers)
    if (!expected || serializeOuter(expected, FAITHFUL) !== before) return left('changed')
  }

  parent.childNodes[parent.childNodes.indexOf(found)] = wanted
  wanted.parentNode = parent
  const document = serialize(doc, FAITHFUL)
  const spliced = html.slice(0, source.startOffset) + after + html.slice(source.endOffset)
  /* Badly nested markup reaches past the element it starts in: an unclosed <b> goes on in what follows, a <div> in a
     <table> stands before it. Cutting the element out of the source would change those too, so the document is then
     written out whole. Where that reads as something else as well, the element cannot stand here (a list in a <p>). */
  const written = [spliced, document].find((html) => serialize(parsers.parse(html), FAITHFUL) === document)
  return written === undefined ? left('malformed') : { ok: true, html: written }
}

/** parse5's own tree, written so that it reads back the same: the parser drops a line break that a <pre> begins with,
 *  so one that belongs to the text is written twice (src/lib/markup.ts is the browser's side). */
const FAITHFUL: SerializerOptions<Tree.DefaultTreeAdapterMap> = {
  treeAdapter: {
    ...defaultTreeAdapter,
    getTextNodeContent(text) {
      const holder = text.parentNode
      const first = holder && 'tagName' in holder && DROPS_BREAK.test(holder.tagName) && holder.childNodes[0] === text
      return first && text.value.startsWith('\n') ? `\n${text.value}` : text.value
    },
  },
}
const DROPS_BREAK = /^(?:pre|textarea|listing)$/

function isInBody(parent: Tree.ParentNode | null | undefined): parent is Tree.Element {
  return !!parent && 'tagName' in parent && parent.tagName !== 'html'
}

/** The one element `markup` is where `parent` holds it, given `id`; undefined when it is anything else. */
function onlyElement(
  markup: string,
  parent: Tree.Element,
  id: string,
  { parseFragment }: StampParsers,
): Tree.Element | undefined {
  const [only, another] = parseFragment(parent, markup, {}).childNodes
  if (!only || another || !('tagName' in only) || elementsWithId(only, id).length) return undefined
  const carried = only.attrs.find(({ name }) => name === DOOP_ATTR.id)
  if (carried) carried.value = id
  else only.attrs.push({ name: DOOP_ATTR.id, value: id })
  return only
}
