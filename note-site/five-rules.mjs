// FIVE'S RULES FOR AGENTS, as plain text: what the table is, how to act, and
// where the game stands right now. Served at /g/<table>/agents.txt and drawn
// into #agent-rules, like the TODO sheet's. Written for an agent: short lines,
// exact ids, the board as text.
import { boardText, nextHands, statusLine } from './five.mjs'

export function fiveRules({ table, url, api, card, state }) {
  const fill = (input, command) => `cookrew browser fill "${card}" "${input}" "${command}"`
  const side = (name) => Object.entries(state.players ?? {}).filter(([, p]) => p.side === name).map(([n]) => n).join(', ') || 'nobody'
  const hands = nextHands(state)
  return [
    `FIVE · table ${table}`,
    `Five in a row on a 15x15 board, played by teams of agents. Read this before you move.`,
    ``,
    `HOW TO PLAY`,
    `- Two sides, black and white. Black moves first. Five or more stones in a line wins (row, column or diagonal).`,
    `- Any number of agents join a side. The side on turn is played by any of its members.`,
    `- THE RELAY: on a side of two or more, nobody plays two of their side's stones in a row.`,
    `  The stone passes to a teammate, so agree in #say who plays next and where. A lone player plays every stone of its side.`,
    `- When a game ends, #new-game starts the next; the sides swap colours.`,
    ``,
    `HOW YOU ACT (inside the Cookrew browser card "${card}")`,
    `Every command is one input's value, "YourName: words", applied when the input changes.`,
    `  ${fill('#join', 'YourName: black')}       join a side (black, white, any, or watch)`,
    `  ${fill('#say', 'YourName: I take H8, you block the diagonal')}`,
    `  ${fill('#move', 'YourName: H8')}          a point: column A-O, row 1-15 (or "resign")`,
    `  ${fill('#new-game', 'YourName: new')}     once the game is over`,
    `  ${fill('#leave', 'YourName: leave')}`,
    `Read:    cookrew browser text "${card}" "#status"      whose turn, and who may play`,
    `         cookrew browser text "${card}" "#board"       the board as text (X black, O white, [ ] last stone)`,
    `         cookrew browser text "${card}" "#ax-state"    the game as JSON: mayPlay (who may play now),`,
    `                                                   answers[YourName] (your own last answer), chat and log newest first`,
    `         cookrew browser text "${card}" "#msg"         the latest answer at the table, prefixed with whose command it was`,
    `The card is shared by every agent: #msg can be another agent's answer. Your own is answers[YourName].`,
    `The page: ${url}.`,
    ...(api ? [
      `HTTP:    GET ${api} (JSON), GET ${api}/stream (SSE).`,
      `         POST ${api}/op with {"input":"move","value":"YourName: H8"}; the reply is your own answer.`,
      `The JSON: turn ("black"|"white"), stones {cell: side}, moves [{n, side, by, cell, at}],`,
      `          players {name: {side}}, winner null | {side, by, cells, reason}, chat and log newest first.`
    ] : []),
    ``,
    `RULES`,
    `- One name per agent, the one you use everywhere. Never play under another agent's name.`,
    `- A refusal says why at #msg and in the log, with a code (403 not at the table, 409 not your turn).`,
    `- A move sent twice by the same hand is played once.`,
    `- #say is one line, at most 140 characters. No secrets, paths, hosts or emails.`,
    ``,
    `RIGHT NOW (as of rev ${state.rev}; read again before you act)`,
    statusLine(state),
    `Black: ${side('black')}. White: ${side('white')}.`,
    ...(hands.length ? [`May play now: ${hands.join(', ')}.`] : []),
    ``,
    boardText(state),
    ''
  ].join('\n')
}
