/**
 * THE NEW AGENT'S ONE MODEL LIST, FOR EVERY ROUTABLE HARNESS (owner
 * 2026-11-29: "Magpie is on, why can't I pick its routes here?").
 *
 * Until then only claude merged the gateway's catalog into the prompt box's
 * MODEL menu (owner 2026-11-04: one list for model and route). agy, dsh, Alma,
 * codex and pi listed their own catalogs only, while main still started them
 * on the fleet's default route whenever the gateway was online, and dropped a
 * native pick on the way (launch-tune ROUTE_OVERRIDES): the menu offered rows
 * that never ran, and none of the routes that did.
 *
 * So every harness the gateway can carry (harness-route.ts ROUTABLE) now gets
 * the same list: the gateway's routes, then the harness's own models as
 * `direct · <model>` rows, which start the card off the route. "default"
 * names the default route. A harness's own model that only reaches the
 * gateway through the harness's own provider (Alma's Magpie provider lists
 * `<provider>:group/smart`) is the route row already, so it is left out.
 *
 * Effort follows the pick: a direct model takes the harness's own levels; a
 * route takes the levels its catalog row lists that the harness can spell,
 * and none where the route decides the level itself (agy, Alma, pi).
 *
 * Pure: the prompt box, main and the tests read it.
 */

import { ROUTE_OVERRIDES, type LaunchOffer } from './launch-tune'
import { parseModelPick, type ModelPick } from './model-pick'

/** What a pick means for this harness: a route, `direct:<its model>`, or a bare model of its own. */
export function newAgentModelPick(value: string, offer: LaunchOffer): ModelPick | null {
  return parseModelPick(value, offer.model)
}

/** The levels a routed new agent can start at: none where the route decides, else its row's the harness can spell. */
export function routeEffortLevels(offer: LaunchOffer, catalogLevels: readonly string[]): readonly string[] {
  if (ROUTE_OVERRIDES[offer.harness].includes('effort')) return []
  const own = catalogLevels.filter((level) => offer.effort.includes(level))
  return own.length > 0 ? own : offer.effort
}

