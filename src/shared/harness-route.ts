import { HARNESS_IDS, type HarnessId } from './harness-catalog'
import { unsupported, type PerHarness } from './harness-support'

/**
 * WHICH HARNESSES THE GATEWAY CAN CARRY — the one table. Main's spawn env
 * (route-env.ts ROUTABLE), the card's RTE dial (harness-features.ts routeDial)
 * and R1's "routes" tick (route-view.ts) all read it, so the three can never
 * drift again: until 2026-11-29 they were three hand-kept copies, and pi was
 * routed by the fleet default while its dial still said it could not be.
 *
 * Null = routable, each proven with one real turn through the gateway:
 * claude/codex/opencode/pi 2026-10-11, dsh 2026-11-28, agy and alma
 * 2026-11-29 (agy 1.5.18 on the Gemini API with a per-card custom model;
 * Alma 0.4.1197 on its own provider whose base URL is the gateway).
 * A sentence = why not, said on the dial ("direct · <reason>") and on R1.
 */
export const NOT_ROUTABLE_REASON: Readonly<Record<HarnessId, string | null>> = {
  claude: null,
  codex: null,
  opencode: null,
  pi: null,
  agy: null,
  // `magpie devin <model>` answers "Devin can't be connected to magpie"
  // (magpie 0.1.5057, 2026-11-29): Devin takes no base URL or key.
  devin: 'Devin runs on its own Cognition account: no gateway or own key reaches it',
  dsh: null,
  alma: null
}

export const ROUTABLE: Readonly<Record<HarnessId, boolean>> = Object.freeze(
  Object.fromEntries(HARNESS_IDS.map((id) => [id, NOT_ROUTABLE_REASON[id] === null])) as Record<HarnessId, boolean>
)

/** The same table as a feature row: true, or unsupported(the reason). */
export const ROUTE_SUPPORT: PerHarness<true> = Object.freeze(
  Object.fromEntries(
    HARNESS_IDS.map((id) => {
      const why = NOT_ROUTABLE_REASON[id]
      return [id, why === null ? true : unsupported(why)]
    })
  ) as PerHarness<true>
)
