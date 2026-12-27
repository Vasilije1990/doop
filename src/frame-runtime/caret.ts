/* What is selected in the open text, found again in the element that takes its place once somebody else has changed it.
   Both are read as lines of characters, whatever elements these are in. */

/** Characters of a text that stand together, from `offset` in `node` on. What has none counts as one, and stands in
 *  front of that place: the end of a line, an image. */
interface Piece {
  characters: string
  node: Node
  offset: number
}

/** White space with a line break in it, which the source is laid out with. */
const SOURCE_BREAK = /([\t\r\f ]*\n[\t\n\r\f ]*)/

/** The text with `\n` between its lines, whether a line has an element of its own, a `<br>` in front or neither. How its
 *  source is laid out makes no difference, unless the text is set to keep that. */
function piecesOf(text: Element): Piece[] {
  const pieces: Piece[] = []
  /* the end of a line, or a break in the source: it counts once something follows, in the same line for a break */
  let held: Piece | undefined
  const add = (characters: string, node: Node, offset: number) => {
    if (held) pieces.push(held)
    held = undefined
    pieces.push({ characters, node, offset })
  }
  const hold = (characters: '\n' | ' ', node: Node, offset: number) => {
    const last = pieces.at(-1)
    if (!last || last.characters.endsWith('\n') || held?.characters === '\n') return
    held = { node, offset, ...held, characters }
  }
  const addText = (node: Text, parent: Element) => {
    if (getComputedStyle(parent).whiteSpace.startsWith('pre')) return add(node.data, node, 0)
    let offset = 0
    for (const part of node.data.split(SOURCE_BREAK)) {
      if (part.includes('\n')) hold(' ', node, offset)
      else if (part) add(part, node, offset)
      offset += part.length
    }
  }
  const read = (parent: Element) =>
    parent.childNodes.forEach((node, offset) => {
      if (node instanceof Text && node.data) addText(node, parent)
      if (node.nodeType !== 1) return
      if (!node.firstChild || !(node instanceof HTMLElement)) {
        add(node.nodeName === 'BR' ? '\n' : '\ufffc', parent, offset)
        return
      }
      const isLine = !getComputedStyle(node).display.startsWith('inline')
      if (isLine) hold('\n', parent, offset)
      read(node)
      if (isLine) hold('\n', node, node.childNodes.length)
    })
  read(text)
  return [...pieces, { ...(held ?? { node: text, offset: text.childNodes.length }), characters: '' }]
}

/** Without the `<br>` at the very end, which starts no line: it keeps an empty last line open. */
const charactersOf = (pieces: Piece[]) =>
  pieces
    .map(({ characters }) => characters)
    .join('')
    .replace(/\n$/, '')

function countBefore(pieces: Piece[], node: Node, offset: number): number {
  const place = document.createRange()
  place.setStart(node, offset)
  let count = 0
  for (const piece of pieces) {
    const isIn = piece.node === node && node.nodeType === 3 && offset <= piece.offset + piece.characters.length
    if (isIn) return count + Math.max(offset - piece.offset, 0)
    if (place.comparePoint(piece.node, piece.offset) >= 0) break
    count += piece.characters.length
  }
  return count
}

function placeAfter(pieces: Piece[], count: number): [Node, number] {
  for (const { characters, node, offset } of pieces) {
    if (count < characters.length) return [node, offset + count]
    count -= characters.length
  }
  const { node, offset } = pieces.at(-1)!
  return [node, offset]
}

/** Where a place is in the changed text, and whether anything beside it is left to tell. */
interface Found {
  at: number
  isSure: boolean
}

/** Where a place `at` characters into `was` is in `now`: in the same line, and there at the same end or beside the same
 *  character. That is the one before it, or the one after it where a selection begins, so that what somebody else has
 *  put there is not selected with the rest. */
function followed(at: number, was: string, now: string, begins: boolean): Found {
  const [lines, linesNow] = [was.split('\n'), now.split('\n')]
  const line = was.slice(0, at).split('\n').length - 1
  const from = lines[line]!
  const inLine = at - startOf(lines, line)
  const isAfter = inLine === 0 || (begins && inLine < from.length)

  const found = lineOf(line, isAfter ? inLine : inLine - 1, lines, linesNow)
  const lineNow = found ?? Math.min(line, linesNow.length - 1)
  const to = linesNow[lineNow]!
  const start = startOf(linesNow, lineNow)
  if (found === undefined) return { at: start + to.length, isSure: false }
  /* an end of a line is one still, unless the line may have been joined to another */
  if (linesNow.length >= lines.length) {
    if (inLine === 0) return { at: start, isSure: true }
    if (inLine === from.length) return { at: start + to.length, isSure: true }
  }
  const behind = from.length - inLine
  const sameBehind = inCommon(from, to, 'end')
  const isBehind = behind <= sameBehind
  if (inLine <= inCommon(from, to, 'start') && !(isAfter && isBehind)) return { at: start + inLine, isSure: true }
  /* with neither side left, what it stood in was replaced: behind what is there instead */
  return { at: start + to.length - Math.min(behind, sameBehind), isSure: isBehind }
}

const startOf = (lines: string[], line: number) => lines.slice(0, line).reduce((sum, { length }) => sum + length + 1, 0)

/** Which line a line is now. With more or fewer lines than before it is the one that has most of what it said around
 *  this character of it: one alone may be the same by chance. */
function lineOf(line: number, character: number, lines: string[], linesNow: string[]): number | undefined {
  if (lines.length === linesNow.length) return line
  const isSame = (some: string[], others: string[]) => some.join('\n') === others.join('\n')
  if (isSame(linesNow.slice(0, line + 1), lines.slice(0, line + 1))) return line
  const below = lines.length - line
  if (isSame(linesNow.slice(-below), lines.slice(-below))) return linesNow.length - below

  const from = lines[line]!
  let found: number | undefined
  let most = 0
  for (const [index, to] of linesNow.entries()) {
    const [start, end] = [inCommon(from, to, 'start'), inCommon(from, to, 'end')]
    const same = Math.max(character < start ? start : 0, character >= from.length - end ? end : 0)
    if (same > most) [found, most] = [index, same]
  }
  return found
}

/** How many characters two lines have in common, from their start on or up to their end. */
function inCommon(one: string, other: string, side: 'start' | 'end'): number {
  let count = 0
  const next = (line: string) => line.at(side === 'start' ? count : -1 - count)
  while (count < one.length && next(one) === next(other)) count++
  return count
}

/** What is selected in `text`, to be selected again in the element that has its place by then. When what was at one end
 *  of it is gone, nothing is: the next key would take out what somebody else has written. */
export function selectedIn(text: Element): (now: Element) => void {
  const selection = getSelection()
  if (!selection || !text.contains(selection.anchorNode) || !text.contains(selection.focusNode)) return () => {}
  const pieces = piecesOf(text)
  const was = charactersOf(pieces)
  const anchor = Math.min(countBefore(pieces, selection.anchorNode!, selection.anchorOffset), was.length)
  const focus = Math.min(countBefore(pieces, selection.focusNode!, selection.focusOffset), was.length)
  const isAll = anchor !== focus && Math.abs(anchor - focus) === was.length
  return (element) => {
    const piecesNow = piecesOf(element)
    const now = charactersOf(piecesNow)
    const place = (at: number, begins: boolean): Found =>
      isAll ? { at: begins ? 0 : now.length, isSure: true } : followed(at, was, now, begins)
    const [first, last] = [place(Math.min(anchor, focus), anchor !== focus), place(Math.max(anchor, focus), false)]
    const start = first.isSure && last.isSure && first.at < last.at ? first : last
    const [from, to] = anchor < focus ? [start, last] : [last, start]
    getSelection()!.setBaseAndExtent(...placeAfter(piecesNow, from.at), ...placeAfter(piecesNow, to.at))
  }
}
