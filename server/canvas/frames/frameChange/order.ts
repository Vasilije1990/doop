import { setImmediate as nextTurn } from 'node:timers/promises'
import type { Canvas, Frame } from '../../../../shared/types.ts'

/* the last write in line for each frame, and for each canvas's components, settled whichever way it ended */
const last = new WeakMap<Frame | Canvas, Promise<void>>()

/**
 * Run a write of a frame's HTML, or of a canvas's components, after the ones that came before it. A save worked out on a worker takes a while, and
 * a small edit that arrives meanwhile would otherwise land first and then be overwritten by the older document. With
 * nothing ahead the write runs at once, as part of this call. One that fails lets the next go on.
 *
 * The next one starts a turn of the event loop later. The frame is a live object, and whoever awaited this write reads
 * from it what they answer, its version among it: that must not be the next write's.
 */
export function inOrder<Result>(
  written: Frame | Canvas,
  write: () => Result | Promise<Result>,
): Result | Promise<Result> {
  const ahead = last.get(written)
  const result = ahead ? ahead.then(write) : write()
  if (!(result instanceof Promise)) return result
  const settled: Promise<void> = result
    .then(ended, ended)
    .then(() => nextTurn())
    .then(() => finished(written, settled))
  last.set(written, settled)
  return result
}

/** whichever way it ended is its caller's to handle */
const ended = () => {}

function finished(written: Frame | Canvas, settled: Promise<void>) {
  if (last.get(written) === settled) last.delete(written)
}

/** Resolves once no write of it is in line; undefined when none is now. */
export function writesAhead(written: Frame | Canvas): Promise<void> | undefined {
  return last.get(written)
}
