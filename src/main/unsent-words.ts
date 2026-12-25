// WORDS SENT, AND STILL IN THE BOX (2026-12-25): a person's words and the Enter behind
// them can reach a busy agent in one read. Claude takes such a burst for a paste, so the
// Enter becomes a line break and the words stay in its box, unsent. The Enter was written
// all the same, and everything here that counts keys then calls the box empty: the next
// dispatch was pasted behind those words, and both went as one prompt. The screen is the
// only witness, so it is read once more before a dispatch goes in.

import { sentPromptOnScreen } from '../shared/turn'
import { claudeBoxText } from './harness-input'

/** Wrapped, indented and trimmed alike: only the characters are compared. */
const squash = (text: string): string => text.replace(/\s+/g, '')

/** A picture's path is drawn as its token. */
const IMAGE_TOKEN_RE = /\[Image #\d+\]/g

/**
 * Do the words a person last sent still stand in the agent's box on this screen? The box
 * holds all of them, or the part of a long prompt it has room for. No when the newest sent
 * prompt on the screen is those same words: they went, and the box only offers them again.
 * No for a harness whose box cannot be read.
 */
export function sentWordsInBox(screen: string, sent: string): boolean {
  const words = squash(sent)
  const box = squash((claudeBoxText(screen) ?? '').replace(IMAGE_TOKEN_RE, ''))
  if (words === '' || box === '' || !words.includes(box)) return false
  const echo = squash(sentPromptOnScreen(screen) ?? '')
  return echo === '' || !words.startsWith(echo)
}
