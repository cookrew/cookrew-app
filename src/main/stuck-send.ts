// A SEND THAT STAYED IN THE BOX IS FINISHED, OR THE PERSON HEARS OF IT (2026-12-25): the Enter
// behind a person's words can be read as a line break (unsent-words.ts). The words then stand
// in the agent's box while the card shows them as sent. So a moment after each send the box is
// read. The Enter is pressed once more only when the box holds exactly those words and the
// line break it became, and nothing was typed since: it can send nothing else, and there is
// no unread Enter left for it to run into. Words that still stand after the last look are said.

import type { SentWords } from './unsent-words'
import { enterBecameBreak, sentWordsInBox } from './unsent-words'

/** When the box is read, in ms after the Enter. Words that are gone end the looking. */
const LOOKS_MS: readonly number[] = [2500, 5000, 10_000]
/** Once said, how often it is asked whether they went after all (an agent that was only stalled). */
const AFTER_MS = 30_000

/** What the person is told of words that stay unsent: where they are. */
export const leftWords = (takenBack: boolean): string =>
  takenBack
    ? 'Your last message is back in the box, unsent. Press Enter to send it again.'
    : "Your last message is still in the agent's own input box, unsent. Open its terminal and press Enter there."

export interface StuckSendDeps {
  /** The agent's screen as it stands now, read from the pane itself. */
  screen: (id: string) => Promise<string | null>
  /**
   * May Cookrew press a key here, now: no question open, no delivery holding or awaiting the box.
   * `mirror` is the screen as this process has it this very moment: the pane's read is some ms old.
   */
  free: (id: string) => { mirror: string } | null
  /** Enter, alone, on the owner's road. */
  enter: (id: string) => Promise<unknown>
  /** The words are still there, and nothing more is done about it. True when they are the person's draft again. */
  left: (id: string, sent: SentWords) => boolean
  /** Words said to be left have gone since, with nothing typed here. */
  gone: (id: string) => void
  after?: (ms: number, run: () => void) => () => void
}

const realAfter = (ms: number, run: () => void): (() => void) => {
  const timer = setTimeout(run, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

interface Watch {
  readonly sent: SentWords
  readonly cancel: () => void
}

export class StuckSends {
  private readonly watches = new Map<string, Watch>()

  constructor(private readonly deps: StuckSendDeps) {}

  /** The person sent these words to this agent just now. */
  sent(id: string, sent: SentWords): void {
    this.typed(id)
    this.wait(id, sent, 0, false)
  }

  /** Anything typed since: the box is the person's again, and this looks no further. */
  typed(id: string): void {
    this.watches.get(id)?.cancel()
    this.watches.delete(id)
  }

  private wait(id: string, sent: SentWords, look: number, pressed: boolean): void {
    const delay = look < LOOKS_MS.length ? LOOKS_MS[look] - (LOOKS_MS[look - 1] ?? 0) : AFTER_MS
    const cancel = (this.deps.after ?? realAfter)(delay, () => {
      this.look(id, watch, look, pressed).catch((error) => console.error('Reading a box after a send failed:', error))
    })
    const watch: Watch = { sent, cancel }
    this.watches.set(id, watch)
  }

  private async look(id: string, watch: Watch, look: number, pressed: boolean): Promise<void> {
    const { sent } = watch
    const screen = await this.deps.screen(id)
    // Typed into, or sent to again, while the pane was read: that screen is old.
    if (this.watches.get(id) !== watch) return
    this.watches.delete(id)
    const said = look >= LOOKS_MS.length
    if (said && (screen === null || sentWordsInBox(screen, sent))) return this.wait(id, sent, look, pressed)
    if (said) return this.deps.gone(id)
    if (screen === null || !sentWordsInBox(screen, sent)) return
    const now = !pressed && enterBecameBreak(screen, sent) ? this.deps.free(id) : null
    const press = now !== null && enterBecameBreak(now.mirror, sent)
    if (look + 1 < LOOKS_MS.length) {
      if (press) {
        // This Enter comes back as typing (typed), so the next look is set after it.
        await this.deps.enter(id)
        if (this.watches.has(id)) return
      }
      this.wait(id, sent, look + 1, pressed || press)
      return
    }
    // Only a draft given back has to be taken away again if the agent takes the words after all.
    if (this.deps.left(id, sent)) this.wait(id, sent, look + 1, pressed)
  }
}
