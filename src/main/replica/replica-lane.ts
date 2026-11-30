/**
 * ONE CARD PAGE, EITHER HANDS OR EYES (replica-hub.ts).
 *
 * The tile pump (replica-tiles.ts) screenshots the card page; a phone's intent
 * (replica-intents.ts) sends it trusted input. Measured in real Chrome
 * (replica-tiles-real-chrome.integration.test.ts, five drags into a
 * cross-origin frame, every event the frame saw numbered): with no tiles, 80
 * of 80 events arrived, three runs out of three. With the pump running and
 * nothing in between, drags lost their press, their release and moves. With
 * captures kept apart from input but input going 100 ms after a capture, 76
 * and 79 of 80 still arrived; at 300 ms, 80 of 80 three times. A screenshot
 * disturbs Chrome's routing of input into another site's frame for a while
 * after it answers, and a captcha that misses the press fails the person. So:
 *
 *   input     waits for a capture in flight and REPLICA_CAPTURE_SETTLE_MS
 *             after it, then holds the lane while it runs, and
 *             REPLICA_INPUT_QUIET_MS after (Chrome delivers into a frame after
 *             the CDP call answers).
 *   capture   is skipped (null) while an input is queued, running, or quiet:
 *             the pump keeps that node's last tile for one more round.
 *
 * Input always wins: a tile is late by a round, a press is never lost. The
 * price is at most REPLICA_CAPTURE_SETTLE_MS before an intent, and only while
 * a page has ROI nodes on screen: a page without any is never captured.
 */

export const REPLICA_INPUT_QUIET_MS = 200
/** How long after a capture ends before input may go (measured above: 100 ms still lost events, 300 ms none). */
export const REPLICA_CAPTURE_SETTLE_MS = 300

export interface PageLane {
  /** Trusted input on the page: after any capture in flight, with no capture until it is done and quiet. */
  input<T>(run: () => Promise<T>): Promise<T>
  /** A screenshot of the page, or null when input holds the lane. */
  capture<T>(run: () => Promise<T>): Promise<T | null>
}

export interface PageLaneOptions {
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
}

export function createPageLane(options: PageLaneOptions = {}): PageLane {
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let inputs = 0
  let capturedAt = Number.NEGATIVE_INFINITY
  let quietUntil = Number.NEGATIVE_INFINITY
  let capturing: Promise<unknown> | null = null

  return {
    input: async (run) => {
      inputs += 1
      try {
        while (capturing) await capturing.catch(() => undefined)
        const settle = capturedAt + REPLICA_CAPTURE_SETTLE_MS - now()
        if (settle > 0) await sleep(settle)
        return await run()
      } finally {
        inputs -= 1
        quietUntil = now() + REPLICA_INPUT_QUIET_MS
      }
    },
    capture: async (run) => {
      if (inputs > 0 || now() < quietUntil || capturing) return null
      const shot = run()
      capturing = shot
      try {
        return await shot
      } finally {
        if (capturing === shot) capturing = null
        capturedAt = now()
      }
    }
  }
}
