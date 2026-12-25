// AN ASK THAT WAITS FOR ITS ANSWER STAYS OUT OF A BOX WITH A PERSON'S WORDS IN IT, as one sent
// with --no-wait does (dispatch.ts · ownerComposing, its queue). Typed behind them it sent the
// half-typed words as the start of its own prompt (measured 2026-12-25).

import { claudeBoxEmpty } from './harness-input'

export interface BoxDeps {
  /** Is the person writing there, as far as the keys that went in say? */
  composing: (id: string) => boolean
  /** Are any of those keys still in the box, by the same count? */
  draft: (id: string) => boolean
  /** The pane's screen as it stands now. */
  screen: (id: string) => Promise<string | null>
  /** Words already sent whose Enter never took, on this screen (unsent-words.ts). */
  wordsLeft: (id: string, screen: string) => boolean
}

/**
 * Does a person's text stand in this agent's box? The pane is asked wherever the count of keys
 * cannot say: a mark with no words behind it may be old (it outlives restarts, and an erase
 * nobody could prove), and words that were sent may never have left. The count is read again
 * after it: a key typed meanwhile is in the count and not on that screen. With a mark, a box
 * that cannot be read counts as taken.
 */
export async function boxTaken(id: string, deps: BoxDeps): Promise<boolean> {
  if (deps.composing(id) && deps.draft(id)) return true
  const screen = await deps.screen(id)
  if (deps.composing(id)) return deps.draft(id) || screen === null || !claudeBoxEmpty(screen)
  return screen !== null && deps.wordsLeft(id, screen)
}

export interface OldMarkDeps extends Pick<BoxDeps, 'draft' | 'screen'> {
  /** Does a mark say the person's keys may be in this box? */
  marked: (id: string) => boolean
  /** Is a submission on its way into it right now? */
  held: (id: string) => boolean
  /** Is its pane surely gone? Not when nobody can say. */
  gone: (id: string) => Promise<boolean>
  drop: (id: string) => void
}

/**
 * Drop the mark of a draft that is no longer there: its pane is gone, or its box is drawn and
 * empty and no key of this run is counted in it. The mark never runs out by itself, and every
 * message for that agent waited behind it for an hour and failed (30 agents, 2026-12-25). True
 * when it was dropped. Text in the box, or a box that cannot be read, keeps it.
 */
export async function dropOldMark(id: string, deps: OldMarkDeps): Promise<boolean> {
  const mayBeOld = (): boolean => deps.marked(id) && !deps.held(id) && !deps.draft(id)
  if (!mayBeOld()) return false
  const screen = await deps.screen(id)
  const empty = screen !== null ? claudeBoxEmpty(screen) : await deps.gone(id)
  // A key typed while the pane was read is counted by now.
  if (!empty || !mayBeOld()) return false
  deps.drop(id)
  return true
}

export interface BoxWait {
  /** How long to wait before giving up; then nothing was typed. */
  limitMs?: number
  everyMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/** True once the box is free; false when the person's words still stood there at the limit. */
export async function waitForBox(taken: () => Promise<boolean>, wait: BoxWait = {}): Promise<boolean> {
  const { limitMs = 10 * 60_000, everyMs = 1000, now = Date.now } = wait
  const sleep = wait.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const until = now() + limitMs
  while (await taken()) {
    if (now() >= until) return false
    await sleep(everyMs)
  }
  return true
}
