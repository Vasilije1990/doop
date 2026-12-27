import type { Frame } from '../shared/types.ts'
import { typistIn } from './realtime/rooms.ts'
import { RetryLaterError } from './retryLater.ts'

/** Someone has a text field of the frame open. */
class FrameInUseError extends RetryLaterError {
  constructor(typist: string) {
    super(
      `${typist} is typing in this frame, so nothing was written. Go on with something else and send this again once they have finished.`,
    )
    this.name = 'FrameInUseError'
  }
}

export function refuseWhileTyping(frame: Frame) {
  const typist = typistIn(frame)
  if (typist !== undefined) throw new FrameInUseError(typist)
}
