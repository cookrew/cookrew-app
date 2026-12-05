/**
 * ONE DOMSNAPSHOT PER CARD, SHARED BY EVERY PHONE WATCHING IT (review 2026-12-05: three phones on one card kept the
 * main process 75% busy).
 *
 * A capture reads the whole document, not a viewport, so its answer is the same for every viewer. Two phones
 * watching one card now join a capture already in flight (one younger than CAPTURE_JOIN_MS; an older one is
 * finished first, then a fresh one is taken), instead of each asking Chrome on its own. Each phone still converts
 * and diffs for itself: its viewport, its gen and its tables are its own.
 */
import type { ReplicaCdp } from '../replica/replica-tap'

/** A capture this young is joined rather than waited out and taken again. */
export const CAPTURE_JOIN_MS = 1_500

interface Inflight {
  readonly started: number
  readonly answer: Promise<unknown>
}

const inflight = new WeakMap<ReplicaCdp, Inflight>()

/** The next capture of this card's active page: the one in flight, or a new one after it. */
export function captureSnapshot(cdp: ReplicaCdp, computedStyles: readonly string[]): Promise<unknown> {
  const running = inflight.get(cdp)
  if (running && Date.now() - running.started <= CAPTURE_JOIN_MS) return running.answer
  const started = Date.now()
  const answer = (running ? running.answer.catch(() => undefined) : Promise.resolve())
    .then(() =>
      cdp.send('DOMSnapshot.captureSnapshot', {
        computedStyles: [...computedStyles],
        includePaintOrder: true,
        includeDOMRects: true
      })
    )
    .finally(() => {
      const now = inflight.get(cdp)
      if (now && now.answer === answer) inflight.delete(cdp)
    })
  inflight.set(cdp, { started, answer })
  return answer
}
