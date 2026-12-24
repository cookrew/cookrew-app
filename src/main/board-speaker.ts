// WHO WRITES ON THE BOARD, WHEN AN AGENT DOES. The sheet's grammar is
// "Name: command", and the name an agent was started with is the one in its
// system prompt for good; Sous renames most agents after their first prompt.
// Such an agent went on writing under a name no card wore, and its lines were
// never found again. The daemon knows which card a `cookrew browser fill`
// comes from, so on the board's own inputs it writes that card's name now.
//
// Only an agent's fill of the board's card: the person typing on the page, a
// bare shell and a caller over HTTP say who they are themselves.

import { splitCommand } from '../../note-site/board.mjs'
import { boardName } from './todo-board'

const BOARD_INPUT = /^#(?:join|new|act-L\d{1,5})$/

/** `fill <card> <input> <Name: command>` with the name the caller wears now; the same args when there is nothing to say. */
export function asBoardSpeaker(args: readonly string[], name: string): string[] {
  const [verb, card, input, value = ''] = args
  if (verb !== 'fill' || !BOARD_INPUT.test(input ?? '')) return [...args]
  const said = splitCommand(value)
  const now = boardName(name)
  if (!said || said.name === now) return [...args]
  return [verb, card, input, `${now}: ${said.rest}`]
}

/** What the agent is told when its line was written under another name than the one it gave. */
export const speakerNote = (name: string): string => `You are "${boardName(name)}" on this board now: written under that name.`
