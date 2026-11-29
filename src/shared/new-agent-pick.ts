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

import { ROUTABLE } from './harness-route'
import { ROUTE_OVERRIDES, cleanLaunchTune, effortOffer, type LaunchOffer, type LaunchTune } from './launch-tune'
import { DIRECT, directValue, keptEffort, modelRows, parseModelPick, type ModelPick, type ModelRow } from './model-pick'

/** The gateway's catalog as the prompt box holds it (route-view.routeChoices + RouteState.models). */
export interface GatewayCatalog {
  /** route-view.routeChoices: direct, groups, models. */
  ids: readonly string[]
  models: readonly { id: string; levels: readonly string[] }[]
  defaultModel: string | null
}

/** Whether this harness's new agent picks from the one list: it is routable and the gateway lists something. */
export function mergesGateway(offer: LaunchOffer | null, gateway: GatewayCatalog | null): offer is LaunchOffer {
  return offer !== null && ROUTABLE[offer.harness] && gateway !== null && gateway.ids.length > 0
}

/** A harness model that names a gateway route behind a provider prefix (`<provider>:group/smart`). */
function viaGateway(model: string, ids: ReadonlySet<string>): boolean {
  if (ids.has(model)) return true
  const colon = model.indexOf(':')
  return colon > 0 && ids.has(model.slice(colon + 1))
}

/** The harness's own models the route rows do not already stand for, in its catalog's order. */
export function nativeModels(offer: LaunchOffer, gatewayIds: readonly string[]): string[] {
  const ids = new Set(gatewayIds.filter((id) => id !== DIRECT))
  return offer.model.filter((model) => !viaGateway(model, ids))
}

/** The rows: routes (claude, groups, other providers), then the harness's own models, direct. */
export function newAgentRows(offer: LaunchOffer, gateway: GatewayCatalog): ModelRow[] {
  return modelRows(gateway.ids, nativeModels(offer, gateway.ids))
}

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

/** The effort rows for a model pick (null: the default, which is the default route when there is one). */
export function newAgentEffortLevels(offer: LaunchOffer, value: string | null | undefined, gateway: GatewayCatalog): readonly string[] {
  const asked = value ?? gateway.defaultModel
  const pick = asked ? newAgentModelPick(asked, offer) : null
  if (pick === null) return offer.effort
  if (pick.route !== undefined && pick.route !== DIRECT) {
    return routeEffortLevels(offer, gateway.models.find((m) => m.id === pick.route)?.levels ?? [])
  }
  return effortOffer(offer, pick.alias)
}

/**
 * The remembered pick, as far as the one list takes it now: a route the
 * gateway still lists, a direct model the harness still offers, with an
 * effort that model takes. Another harness's bare model, remembered from
 * before the one list, now means what it ran as when the card was direct.
 * Without the one list, the pick is narrowed as before (cleanLaunchTune).
 */
export function newAgentPick(tune: LaunchTune, offer: LaunchOffer | null, gateway: GatewayCatalog | null): LaunchTune {
  if (!mergesGateway(offer, gateway) || gateway === null) return cleanLaunchTune(offer, tune)
  const read = tune.model !== undefined ? newAgentModelPick(tune.model, offer) : null
  // A bare model of the harness's own with a slash (pi's `ifunk/k3`) reads as a
  // route id; one the gateway does not list is the harness's model, as it was.
  const ownSlashed = read?.route !== undefined && read.route !== DIRECT && !gateway.ids.includes(read.route) && offer.model.includes(read.route)
  const parsed: ModelPick | null = ownSlashed && tune.model !== undefined ? { alias: tune.model } : read
  if (tune.model === undefined && offer.harness !== 'claude') {
    // The default: the default route, whose level may be its own (agy, Alma, pi).
    const effort = keptEffort(tune.effort, newAgentEffortLevels(offer, null, gateway))
    return effort !== null ? { effort } : {}
  }
  // Claude's bare alias keeps its older meaning (main routes it, claude-model-route.ts).
  if (parsed === null || (parsed.route === undefined && offer.harness === 'claude')) return cleanLaunchTune(offer, tune)
  const effortOnly = (): LaunchTune => cleanLaunchTune(offer, tune.effort ? { effort: tune.effort } : {})
  if (parsed.route !== undefined && parsed.route !== DIRECT && !gateway.ids.includes(parsed.route)) return effortOnly()
  const model = parsed.route === undefined ? directValue(parsed.alias) : (tune.model as string)
  const effort = keptEffort(tune.effort, newAgentEffortLevels(offer, model, gateway))
  return { model, ...(effort !== null ? { effort } : {}) }
}
