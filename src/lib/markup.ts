/* An element's markup, its own tag included, written so that it reads back the same. A parser drops a line break that a
   <pre> begins with, and `outerHTML` writes one that belongs to the text as any other, so that it is gone once read
   again: it is written twice (shared/elementEdit.ts is the server's side). Imports nothing: the frame runtime uses it. */

const DROPS_BREAK = 'pre, textarea, listing'

function losesBreak(el: Element): boolean {
  return el.matches(DROPS_BREAK) && el.firstChild?.nodeType === 3 && el.firstChild.nodeValue!.startsWith('\n')
}

export function markupOf(el: Element): string {
  const losing = (root: Element) => [root, ...root.querySelectorAll(DROPS_BREAK)].filter(losesBreak)
  if (!losing(el).length) return el.outerHTML
  const copy = el.cloneNode(true) as Element
  for (const { firstChild } of losing(copy)) firstChild!.nodeValue = `\n${firstChild!.nodeValue}`
  return copy.outerHTML
}
