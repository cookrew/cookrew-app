// AN ASK THAT WAITS FOR ITS ANSWER STAYS OUT OF A BOX WITH A PERSON'S WORDS IN IT, as one sent
// with --no-wait does (dispatch.ts · ownerComposing, its queue). Typed behind them it sent the
// half-typed words as the start of its own prompt (measured 2026-12-25).

import { claudeBoxEmpty, claudeBoxText } from './harness-input'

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
 * after it: a key typed meanwhile is in the count and not on that screen. 'unread' is a mark over
 * a box that cannot be read (no pane, or a harness whose box nothing here knows): nobody can say.
 */
export async function boxTaken(id: string, deps: BoxDeps): Promise<boolean | 'unread'> {
  if (deps.composing(id) && deps.draft(id)) return true
  const screen = await deps.screen(id)
  if (!deps.composing(id)) return screen !== null && deps.wordsLeft(id, screen)
  if (deps.draft(id)) return true
  if (screen === null || claudeBoxText(screen) === null) return 'unread'
  return !claudeBoxEmpty(screen)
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
  /** The same where nobody can say whether there are words at all. */
  unreadMs?: number
  everyMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/** 'free' once it is; else what stood in the way at the limit: the person's words, or a box nobody can read. */
export async function waitForBox(taken: () => Promise<boolean | 'unread'>, wait: BoxWait = {}): Promise<'free' | 'taken' | 'unread'> {
  const { limitMs = 10 * 60_000, unreadMs = 15_000, everyMs = 1000, now = Date.now } = wait
  const sleep = wait.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const until = now() + limitMs
  let unreadSince: number | null = null
  for (;;) {
    const answer = await taken()
    if (answer === false) return 'free'
    unreadSince = answer === 'unread' ? (unreadSince ?? now()) : null
    if (unreadSince !== null && now() - unreadSince >= unreadMs) return 'unread'
    if (now() >= until) return answer === 'unread' ? 'unread' : 'taken'
    await sleep(everyMs)
  }
}

/** Why an ask was not typed, for the one who sent it. */
export function boxRefusal(name: string, why: 'taken' | 'unread'): string {
  return why === 'taken'
    ? `${name}: busy — the person has unsent words in its input box; nothing was typed. Ask again later, or send it with --no-wait and it goes in when the box is free.`
    : `${name}: busy — the person may have unsent words in its input box, which Cookrew cannot read; nothing was typed. Look with: cookrew check "${name}". Any message the person sends it, or a restart of that agent, clears this.`
}
