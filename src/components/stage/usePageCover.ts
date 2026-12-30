import { useLayoutEffect, useState, type RefObject } from 'react'
import { farOffscreen } from '../../hooks/use-parked-frames'
import { useCamera } from '../../lib/camera'
import { editorSession } from '../../lib/editorSession'
import { requestFrame } from '../../lib/frameBridge'
import { currentPageCanvas } from '../../lib/pages'
import { useStore } from '../../lib/store'

/* A page of very many designs, or one whose HTML does not come, must not stay out of sight. */
const LIMIT_MS = 8000

function framesInView(stage: HTMLElement) {
  const { viewport } = useCamera.getState()
  const size = { width: stage.clientWidth, height: stage.clientHeight }
  return (currentPageCanvas()?.frames ?? []).filter((f) => !f.hidden && !farOffscreen(f, viewport, size, 0, 0))
}

/** Is the page that opens still to be kept out of sight? Until the designs in view are drawn, so that they appear
 *  together. Frames out of view come in behind it. A rejoin of the page on screen covers nothing.
 *
 *  Call it after the effect that places the camera on the page. */
export function usePageCover(stageRef: RefObject<HTMLElement | null>, pageLoading: boolean): boolean {
  const page = useStore((s) => s.canvas && `${s.canvas.id}/${s.activePageId}`)
  const [opened, setOpened] = useState<string | null>(null)
  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage || pageLoading || page === opened) return
    let left = false
    let next = 0
    const open = () => {
      if (!left) setOpened(page)
    }
    const limit = window.setTimeout(open, LIMIT_MS)

    function check() {
      const { pendingFrames } = useStore.getState()
      const { startingFrames } = editorSession()
      const frames = framesInView(stage!)
      if (!frames.length) return open()
      if (frames.some((f) => (pendingFrames[f.id] && !f.html) || startingFrames.has(f.id))) {
        next = requestAnimationFrame(check)
        return
      }
      const painted = frames.map((f) => requestFrame(f.id, 'doop:painted', {}, { timeout: LIMIT_MS }))
      void Promise.all(painted).then(open)
    }
    check()
    return () => {
      left = true
      window.clearTimeout(limit)
      cancelAnimationFrame(next)
    }
  }, [stageRef, pageLoading, page, opened])
  return pageLoading || page !== opened
}
