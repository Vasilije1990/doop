import { DOOP_ATTR } from '../../shared/doopAttrs'
import { elementPath } from '../../shared/elementPath'
import { find, readDocument, standaloneSelector } from './layers'

const MARKS = new Set<string>(Object.values(DOOP_ATTR))

/** What an element goes by in every version of its document: the id Doop gave it, the one its author did, and for a
 *  part of a component's instance what an override is pinned to: that instance and the part's key. */
function namesOf(el: Element): string[] {
  const names = [DOOP_ATTR.id, 'id']
    .filter((key) => el.getAttribute(key))
    .map((key) => `${key} ${el.getAttribute(key)}`)
  const part = el.getAttribute(DOOP_ATTR.part)
  const instance = el.closest(`[${DOOP_ATTR.instance}]`)
  const instanceId = instance?.getAttribute(DOOP_ATTR.id)
  if (part && instance && instanceId && instance !== el)
    names.push(`part ${instanceId} ${instance.getAttribute(DOOP_ATTR.instance)} ${part}`)
  return names
}

/** The elements of a document by name, null for a name that several have. */
function namedIn(doc: Document): Map<string, Element | null> {
  const named = new Map<string, Element | null>()
  for (const el of doc.querySelectorAll(`[id],[${DOOP_ATTR.id}],[${DOOP_ATTR.part}]`))
    for (const name of namesOf(el)) named.set(name, named.has(name) ? null : el)
  return named
}

const isName = (selector: string) => /^[#[]/.test(selector) && !selector.includes(' > ')

/**
 * The picked layers of a frame after somebody else has changed its document from `before` to `after`, those left out
 * of which nobody can say where they are now. A pick is a path, which counts elements: in another document it may lead
 * to another layer. So only ids tell which layer is which: its own, or that of the nearest layer around it (else the
 * body), as long as that holds what it did. What is in a layer with an id of its own may change, as a component's
 * instances do, and so may Doop's marks.
 *
 * `unsaved`: the frame has a change made here that `after` may lack.
 */
export function followPicks(before: string, after: string, picked: readonly string[], unsaved = false): string[] {
  const was = readDocument(before)
  const now = readDocument(after)
  const [old, current] = [namedIn(was), namedIn(now)]
  const sharedName = (el: Element) => namesOf(el).find((name) => old.get(name) && current.get(name))

  function contentOf(root: Element): Element {
    const copy = root.cloneNode(true) as Element
    for (const attribute of copy.getAttributeNames()) copy.removeAttribute(attribute)
    for (const el of copy.querySelectorAll('*')) {
      const name = sharedName(el)
      for (const attribute of el.getAttributeNames()) if (name || MARKS.has(attribute)) el.removeAttribute(attribute)
      if (!name) continue
      el.replaceChildren()
      el.id = name
    }
    return copy
  }
  const unchanged = new Map<Element, boolean>()
  function holdsTheSame(el: Element, there: Element): boolean {
    const same = unchanged.get(el) ?? contentOf(el).isEqualNode(contentOf(there))
    unchanged.set(el, same)
    return same
  }

  const shape = standaloneSelector({ html: before })
  return picked.flatMap((selector) => {
    /* a shape on the canvas is its frame */
    if (selector === shape) return standaloneSelector({ html: after }) ?? []
    const el = find(was, selector)
    if (isName(selector) && (!el || unsaved)) return selector
    if (!el) return holdsTheSame(was.body, now.body) ? selector : []
    const steps: number[] = []
    let around = el
    while (around !== was.body && !sharedName(around)) {
      const parent = around.parentElement
      if (!parent) return []
      steps.unshift([...parent.children].indexOf(around))
      around = parent
    }
    const there = around === was.body ? now.body : current.get(sharedName(around)!)!
    if (around !== el && !holdsTheSame(around, there)) return []
    const layer = steps.reduce((at, step) => at.children[step]!, there)
    const path = elementPath(layer)
    /* an author's id that a copy has too leads to the first of them */
    return find(now, path) === layer ? path : []
  })
}
