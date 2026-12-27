import { createHash } from 'node:crypto'
import type { TurnPage, TurnRecord } from '../shared/turn'

// A FEED'S PAGE CARRIES WHAT ITS ROWS SHOW OF A PROMPT. The Active feed asks for an agent's newest
// turns and shows six lines of each prompt until it is opened. Of the pages one busy workspace asked
// for (566 KB on the wire), nine tenths were whole prompts: agents brief each other at length. A
// client that says how much it wants (`promptMax`) gets a finished turn's longer prompt cut there,
// with the whole one's length and hash, and reads that turn by its index when it needs the rest.
// Replies are never cut: they are 3 % of those bytes, and a read is acknowledged by their words.

/** The whole prompt a cut one stands for (native/core/source/turn_cut.go reads it). */
export interface TextCut {
  /** UTF-16 units, as `cutNorm` leaves it. */
  length: number
  /** The first 16 characters of its SHA-256 in base64url. */
  hash: string
}

type CutTurn = TurnRecord & { promptCut?: TextCut }

const LEAST = 200

/** The words both sides hash: one kind of line end, no blanks around them. */
function cutNorm(text: string): string {
  const lines = text.replace(/\r\n/g, '\n')
  const blank = (at: number): boolean => ' \t\r\n'.includes(lines[at])
  let from = 0
  let to = lines.length
  while (from < to && blank(from)) from++
  while (to > from && blank(to - 1)) to--
  return lines.slice(from, to)
}

function textCut(text: string): TextCut {
  const whole = cutNorm(text)
  return { length: whole.length, hash: createHash('sha256').update(whole).digest('base64url').slice(0, 16) }
}

/** The first `max` units, never half a character. */
function prefix(text: string, max: number): string {
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

// What the view reads whole: a harness's notice (its summary can stand anywhere in it), and a room's
// "who: words" lines, one bubble each, which the first line gives away. "[from: …]" is a signature.
const WHOLE = /^\s*(?:<task-notification>|[^\n:[]{1,40}: )/

function cutTurn(turn: TurnRecord, max: number): CutTurn {
  // A turn still open is matched with the live report by its prompt.
  if (turn.index < 1 || turn.endedAt <= 0 || (turn.uuid && !turn.final)) return turn
  if (turn.prompt.length <= max || WHOLE.test(turn.prompt)) return turn
  const prompt = prefix(turn.prompt, max)
  return prompt.trim() === '' ? turn : { ...turn, prompt, promptCut: textCut(turn.prompt) }
}

/** `page` with its finished turns' prompts cut at `max` units; as it is without a usable `max`. */
export function cutPrompts(page: TurnPage, max: number | undefined): TurnPage {
  if (max === undefined || !Number.isInteger(max) || max < LEAST) return page
  return { ...page, turns: page.turns.map((turn) => cutTurn(turn, max)) }
}
