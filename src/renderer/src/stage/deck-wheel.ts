import { settleStep } from './deck'

/**
 * A TWO-FINGER SWIPE ON A TRACKPAD PAGES THE DECK (owner, 2026-11-29).
 *
 * A trackpad sends a stream of wheel events, not a press and a release: the
 * fingers' own movement, then (on a Mac) momentum that decays after they lift.
 * The card follows the stream like a drag; the page turn is decided either
 * when the momentum is plainly dying (three events each smaller than the last,
 * well under the peak) or when the stream goes quiet. After a decision the
 * rest of the stream is swallowed, so one swipe is one page however long its
 * momentum runs. Pure: the hook feeds it deltas and a clock.
 */

/** No wheel event for this long ends a swipe, ms. */
export const WHEEL_QUIET_MS = 140
/** A peak this many px per event or more is a flick: half a card in its direction (deck.ts · settleStep). */
export const WHEEL_FLICK_PX = 24
/** How far the card must have come, in card widths, before dying momentum may decide. */
const DECIDED = 0.2

export class WheelSwipe {
  private acc = 0
  private peak = 0
  private readonly last: number[] = []
  private decided = false

  constructor(
    private readonly width: number,
    private readonly at: number,
    private readonly count: number
  ) {}

  /** The swipe has turned its page (or chosen not to): its remaining events are ignored. */
  get done(): boolean {
    return this.decided
  }

  /**
   * One event's sideways delta (positive = the fingers move left = towards the
   * next card). Returns where the card stands, in card widths, and the step
   * when this event decided it.
   */
  feed(dx: number): { drag: number; step: -1 | 0 | 1 | null } {
    if (this.decided) return { drag: this.dragNow(), step: null }
    this.acc += dx
    const size = Math.abs(dx)
    this.peak = Math.max(this.peak, size)
    this.last.push(size)
    if (this.last.length > 3) this.last.shift()
    const drag = this.dragNow()
    const dying = this.last.length === 3 && this.last[0] > this.last[1] && this.last[1] > this.last[2] && this.last[2] < this.peak * 0.6
    return { drag, step: dying && Math.abs(drag) >= DECIDED ? this.decide() : null }
  }

  /** The stream went quiet: decide now, if no event has. */
  end(): -1 | 0 | 1 {
    return this.decided ? 0 : this.decide()
  }

  private decide(): -1 | 0 | 1 {
    this.decided = true
    const flick = this.peak >= WHEEL_FLICK_PX ? ((-Math.sign(this.acc) || 0) as -1 | 0 | 1) : 0
    return settleStep(this.dragNow(), flick, this.at, this.count)
  }

  /** Card widths moved, rubber-banded past either end and never more than one card. */
  private dragNow(): number {
    const raw = -this.acc / this.width
    const beyond = (this.at === 0 && raw > 0) || (this.at === this.count - 1 && raw < 0)
    return Math.max(-1, Math.min(1, beyond ? raw * 0.35 : raw))
  }
}
