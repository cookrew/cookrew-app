import type { CardRouteState, RouteDecision } from '../shared/route'
import { createStreamPace, differs, type StreamPace } from './stream-pace'

/** One card's route as a stream says it (mobile-api.ts · card-route). */
export type CardRouteRow = CardRouteState & { readonly terminalId: string }

/**
 * A routed agent says its route at every request it makes of a model, a dozen in
 * a turn, and most of what is new in it nobody draws: the model picker shows
 * which model this turn went to and by which group or rule, with the turn's
 * tokens and what they cost (native/app/model_pick.go · routeTurnLine). So a
 * request that went the same way as the last ticks, and so do the tokens.
 */
const ROW_TICKS: ReadonlySet<string> = new Set(['live', 'turn'])
/** Of the last request's decision: which request it was and how it went. The rule is compared by itself. */
const LIVE_TICKS: ReadonlySet<string> = new Set(['session', 'seq', 'tries', 'done', 'status', 'at', 'ttftMs', 'ms', 'rule'])
/** Of a rule, that it was held from the turn's opening and why it matched. */
const RULE_TICKS: ReadonlySet<string> = new Set(['held', 'when'])
const TURN_TICKS: ReadonlySet<string> = new Set(['inputTokens', 'outputTokens', 'cost', 'priced', 'at'])

function routed(before: CardRouteRow, now: CardRouteRow): boolean {
  const rule = (live: RouteDecision | null): object | null => live?.rule ?? null
  return (
    differs(before, now, ROW_TICKS) ||
    differs(before.live, now.live, LIVE_TICKS) ||
    differs(rule(before.live), rule(now.live), RULE_TICKS) ||
    differs(before.turn, now.turn, TURN_TICKS)
  )
}

/** One stream's card routes: at once when the way changed, the tokens once a second. */
export const createCardRoutePace = (send: (row: CardRouteRow) => void): StreamPace<CardRouteRow> => createStreamPace(send, routed)
