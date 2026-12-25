// `cookrew ask "Agent" "…" --no-wait --report`: when that dispatch ends, the
// asker gets one message saying how (agent-notice.ts delivers it). Without it
// an agent that handed work out and ended its turn was never told: it had to
// block on the answer, or come back and look.
//
// The message carries no asker of its own, so two agents cannot wake each
// other in turns.

import { neverTyped, type DispatchRecord } from './dispatch'

/** How much of the reply rides along; the rest is on the agent's card. */
export const REPORT_REPLY_MAX = 600

/** The board line a brief names (L738), if any: the first one. */
export function lineOf(prompt: string): string | null {
  return /(?:^|[^\w-])(L\d{1,5})(?![\w-])/.exec(prompt)?.[1] ?? null
}

type Ended = Pick<DispatchRecord, 'id' | 'state' | 'line' | 'reply' | 'error' | 'turnIndex'>

/** The agent's own file closed the turn as interrupted: somebody stopped it. Every other interruption is only our losing sight of it. */
const stopped = (record: Ended): boolean => record.state === 'interrupted' && record.turnIndex !== undefined

/** The same for the person, when its asker could not be told. */
export function reportMissed(record: Ended, name: string, asker: string): string {
  const how = record.state === 'done' ? 'has answered' : record.state === 'failed' ? 'failed its ask' : neverTyped(record) ? 'never got its ask' : stopped(record) ? 'was stopped before it finished' : 'ended, how is unknown'
  return `${asker} could not be told that ${name}${record.line ? ` (${record.line})` : ''} ${how}`
}

/** One ended ask, in the words its asker reads. `name` is what the agent is called now. */
export function reportText(record: Ended, name: string): string {
  const which = `${name}${record.line ? `, ${record.line}` : ''} (dispatch ${record.id.slice(0, 8)})`
  const look = `cookrew check "${name}"`
  if (record.state === 'done') {
    const reply = record.reply?.trim() ?? ''
    if (!reply) return `You asked to be told: ${which} has answered. Read it with: ${look}`
    const start = Array.from(reply).slice(0, REPORT_REPLY_MAX).join('')
    return start.length < reply.length
      ? `You asked to be told: ${which} has answered. It begins:\n${start}…\n(the rest: ${look})`
      : `You asked to be told: ${which} has answered:\n${reply}`
  }
  const why = record.error ? `: ${record.error}` : ''
  if (record.state === 'failed') return `You asked to be told: your ask to ${which} failed${why}. Look before you ask again: ${look}`
  if (neverTyped(record)) return `You asked to be told: your ask to ${which} was not typed${why}. Send it again if it is still wanted; nothing of it reached the agent.`
  if (stopped(record)) return `You asked to be told: ${which} was stopped before it finished your ask, by a person's Stop or an Esc. What it did until then stands. Look before you ask again: ${look}`
  return `You asked to be told: how your ask to ${which} ended is unknown${why}. It may have been done all the same. Look before you ask again: ${look}`
}
