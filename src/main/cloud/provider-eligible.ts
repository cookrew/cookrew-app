import { OFFICIAL_PROVIDER_ACCOUNT } from '../../shared/cloud'
import { DEFAULT_REGISTRY } from '../../shared/launch-settings'
import type { OwnMark } from './own-mark'

/**
 * IS THIS MACHINE THE OFFICIAL COOKREW CLOUD SERVER (security review M5)?
 * Host mode runs other people's sandboxes on this machine's E2B, so it is
 * opted into, never inferred: COOKREW_PROVIDER_HOST=1, set on Solis alone.
 * Then the official registry, pinned (the app's and the account's), the
 * official account, a proved machine, E2B set up, and a device the REGISTRY
 * does not mark a sandbox (a sandbox's own environment is not asked).
 */

export const PROVIDER_HOST_VAR = 'COOKREW_PROVIDER_HOST'
/** How long the registry's word on this device's sandbox mark is kept. */
const MARK_KEPT_MS = 10 * 60_000

export interface EligibilityDeps {
  /** process.env[PROVIDER_HOST_VAR] */
  optedIn(): string | undefined
  /** The registry this app talks to (registry-origin.ts). */
  appRegistry(): string
  /** The registry the signed-in account is of; null when signed out. */
  accountRegistry(): string | null
  account(): string | null
  trusted(): boolean
  sandboxCapable(): boolean
  ownMark(): Promise<OwnMark>
  now(): number
}

export function createProviderEligibility(deps: EligibilityDeps): { check(): Promise<boolean> } {
  let seen: { at: number; sandbox: boolean } | null = null
  return {
    check: async () => {
      if (deps.optedIn() !== '1') return false
      if (deps.appRegistry() !== DEFAULT_REGISTRY || deps.accountRegistry() !== DEFAULT_REGISTRY) return false
      if (deps.account() !== OFFICIAL_PROVIDER_ACCOUNT || !deps.trusted() || !deps.sandboxCapable()) return false
      if (seen === null || deps.now() - seen.at > MARK_KEPT_MS) {
        const mark = await deps.ownMark().catch((): OwnMark => ({ ok: false }))
        // Unread is not "no sandbox": nothing is hosted on a device the registry has not vouched for.
        if (!mark.ok) return false
        seen = { at: deps.now(), sandbox: mark.sandbox !== null }
      }
      return !seen.sandbox
    }
  }
}
