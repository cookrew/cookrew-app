// A DRAFT PUT ASIDE TO ANSWER A QUESTION, AND GIVEN BACK. Claude (2.1.358) draws its question over a
// person's half-written message and takes no answer while the message stands: "Send or clear your
// message to answer · ctrl+s to stash". So an answer from Cookrew stashes it first (menu-answer.ts).
// Claude keeps it until ctrl+s is pressed on the empty box again (measured), which is done here as soon
// as the question has gone. The keys are counted all the while (turn-tracker.ts): the count, the app's
// box and the agent's box say the same again afterwards.

import { menuUpOnScreen } from '../shared/wait-choice'
import { claudeBoxText } from './harness-input'

export const STASH = '\x13'
const TICK_MS = 200
/** A question tool can hold several questions, and the person may take their time over each. */
const GIVE_UP_MS = 30 * 60_000
const PRESS_MS = 2_000
const GONE_TICKS = 3

const squash = (text: string): string => text.replace(/\s+/g, '')

interface Held {
  readonly draft: string
  /** Ticks left before it is given up, and before ctrl+s may be pressed again. */
  left: number
  pressed: number
  /** Ticks running without the question on the screen: one frame without it is no end of it. */
  gone: number
}

export interface StashedDraftDeps {
  /** The screen as this process has it now; null with no mirror. */
  screen: (id: string) => string | null
  /** What is counted as typed and unsent there. */
  draft: (id: string) => string
  /** Press ctrl+s; false when it was refused. */
  press: (id: string) => boolean
  after?: (ms: number, run: () => void) => void
}

export class StashedDrafts {
  private readonly held = new Map<string, Held>()
  private ticking = false

  constructor(private readonly deps: StashedDraftDeps) {}

  /** This agent's draft was put aside just now. */
  add(id: string): void {
    this.held.set(id, { draft: this.deps.draft(id), left: GIVE_UP_MS / TICK_MS, pressed: 0, gone: 0 })
    this.tick()
  }

  private tick(): void {
    if (this.ticking || this.held.size === 0) return
    this.ticking = true
    const after = this.deps.after ?? ((ms, run) => void setTimeout(run, ms).unref())
    after(TICK_MS, () => {
      this.ticking = false
      for (const [id, one] of [...this.held]) if (this.settled(id, one)) this.held.delete(id)
      this.tick()
    })
  }

  private settled(id: string, one: Held): boolean {
    one.left -= 1
    one.pressed -= 1
    // Written on, or sent: the box is the person's again.
    if (one.left <= 0 || this.deps.draft(id) !== one.draft) return true
    const screen = this.deps.screen(id)
    const box = screen === null || menuUpOnScreen(screen) ? null : claudeBoxText(screen)
    one.gone = box === null ? 0 : one.gone + 1
    if (box === null || one.gone < GONE_TICKS) return false
    // A hint of Claude's own may stand in an empty box: only the draft's words are the draft.
    if (box !== '' && squash(one.draft).includes(squash(box))) return true
    // Given time to show before it is pressed again: a second press would put it aside once more.
    if (box === '' && one.pressed <= 0 && this.deps.press(id)) one.pressed = PRESS_MS / TICK_MS
    return false
  }
}
