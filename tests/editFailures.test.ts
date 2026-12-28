// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Canvas, Frame } from '../shared/types'
import type { EditFailure } from '../src/lib/editFailures'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { ApiError } = await import('../src/lib/api')
const { onEditFailure } = await import('../src/lib/editFailures')
const { beginMutation } = await import('../src/lib/editorMutation')
const { commitFrameEdit } = await import('../src/lib/frameMutations')
const { useStore } = await import('../src/lib/store')
const { noteEditFailed, tellEditFailed } = await import('../src/lib/tellEditFailed')

/* src/lib/editFailures.ts and tellEditFailed.ts: an edit that does not go through is reported with what the person was
   told and why. The sink here stands in for PostHog's. */

let reported: EditFailure[] = []

const frame = { id: 'frame1', canvasId: 'canvas1', pageId: 'p1', name: 'Pricing', html: '<h1>Hi</h1>', updatedAt: 1 }
const open = (id: string, frames: object[]) =>
  useStore.setState({ canvas: { id, name: 'Canvas', frames: frames as Frame[] } as Canvas, notice: null })
const said = () => useStore.getState().notice?.text

function answer(status: number, error: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ error }), { status })),
  )
}

beforeEach(() => {
  reported = []
  onEditFailure((failure) => reported.push(failure))
  open('canvas1', [frame])
})

afterEach(() => {
  onEditFailure(null)
  vi.unstubAllGlobals()
})

describe('an edit that did not go through', () => {
  it('says why the server refused it, and reports the request, the frame and the reason', async () => {
    answer(404, 'frame not found')
    commitFrameEdit('frame1', { x: 0 }, { x: 10 })

    await vi.waitFor(() => expect(reported).toHaveLength(1))
    expect(said()).toBe('frame not found')
    expect(reported[0]).toEqual({
      what: 'Couldn’t save the design. Please try again.',
      reason: 'frame not found',
      status: 404,
      request: 'PATCH /api/frames/:id',
      canvas_id: 'canvas1',
      frame_id: 'frame1',
      frame_here: true,
      shown: true,
    })
  })

  it('tells a save to a frame that was deleted here meanwhile', async () => {
    answer(404, 'frame not found')
    commitFrameEdit('frame1', { x: 0 }, { x: 10 })
    useStore.getState().removeFrame('frame1')

    await vi.waitFor(() => expect(reported).toHaveLength(1))
    expect(reported[0]).toMatchObject({ status: 404, frame_id: 'frame1', frame_here: false })
  })

  it('reports an edit the app refused before any request, with the reason the notice leaves out', async () => {
    const fetched = vi.fn()
    vi.stubGlobal('fetch', fetched)
    useStore.setState({ pendingFrames: { frame1: true } })
    commitFrameEdit('frame1', { html: '<h1>Hi</h1>' }, { html: '<h1>Hello</h1>' })

    await vi.waitFor(() => expect(reported).toHaveLength(1))
    useStore.setState({ pendingFrames: {} })
    expect(fetched).not.toHaveBeenCalled()
    expect(said()).toBe('Couldn’t save the design. Please try again.')
    expect(reported[0]).toMatchObject({ reason: 'This page is still loading; try again in a moment.', shown: true })
    expect(reported[0]).not.toHaveProperty('status')
  })

  it('reports one that failed after the person left, on the canvas it was made on, and shows nothing', async () => {
    const mutation = beginMutation()
    open('canvas2', [])
    mutation.submit(Promise.reject(new ApiError(403, '{"error":"no access"}')), {
      failure: { what: 'Couldn’t save', frameId: 'frame1' },
    })

    await vi.waitFor(() => expect(reported).toHaveLength(1))
    expect(said()).toBeUndefined()
    expect(reported[0]).toMatchObject({ canvas_id: 'canvas1', frame_id: 'frame1', status: 403, shown: false })
    expect(reported[0]).not.toHaveProperty('frame_here')
  })

  it('is reported every time', () => {
    tellEditFailed('That layer is locked.')
    tellEditFailed('That layer is locked.')
    expect(reported).toHaveLength(2)
  })

  it('leaves the names of frames and layers out of the report, not out of the notice', () => {
    tellEditFailed('Couldn’t rename “Q3 layoffs”', { error: new Error('no component "Secret" here, nor «План»') })
    expect(said()).toBe('Couldn’t rename “Q3 layoffs”')
    expect(reported[0]).toMatchObject({ what: 'Couldn’t rename “…”', reason: 'no component “…” here, nor “…”' })
  })

  it('still tells the person when reporting breaks', () => {
    onEditFailure(() => {
      throw new Error('analytics is broken')
    })
    expect(() => tellEditFailed('That layer is locked.')).not.toThrow()
    expect(() => noteEditFailed('Text not opened')).not.toThrow()
    expect(said()).toBe('That layer is locked.')
  })
})

/* Failures that are no edit of the canvas, so they stay plain notices */
const NOT_EDITS = new Set([
  'src/integrations/posthog/heatmaps.ts',
  'src/components/CardFailureNotices.tsx',
  'src/components/frame/FrameComments.tsx',
  'src/lib/api.ts',
  'src/lib/canvasClipboard.ts',
  'src/lib/commentLink.ts',
  'src/lib/commentMove.ts',
  'src/lib/elementLink.ts',
  'src/lib/frameExport.ts',
  'src/lib/libraryResume.ts',
  'src/lib/pageUrl.ts',
])

/** What each `pushNotice(…)` in a source is given, up to the bracket that closes the call. */
function noticesIn(source: string): string[] {
  return source
    .split(/\bpushNotice\(/)
    .slice(1)
    .map((after) => {
      let depth = 1
      const end = after.split('').findIndex((char) => (depth += char === '(' ? 1 : char === ')' ? -1 : 0) === 0)
      return after.slice(0, end)
    })
}

it('has no notice of a failed edit that skips the report', () => {
  const failure = /errorMessage\(|Failed'|Couldn’t|[Cc]ould not/
  const silent = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => join('src', file).replaceAll('\\', '/'))
    .filter((file) => !NOT_EDITS.has(file))
    .filter((file) => noticesIn(readFileSync(file, 'utf8')).some((given) => failure.test(given)))
  expect(silent, 'use tellEditFailed (src/lib/tellEditFailed.ts), or list the file in NOT_EDITS').toEqual([])
})
