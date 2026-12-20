import type { ModelUsage } from '../../shared/cloud'
import type { MachineCredit } from '../../shared/fleet'

/**
 * TODAY'S MODEL CREDIT, ON THE MACHINE'S OWN LINE (2026-12-20). A cloud sandbox
 * spends its owner's daily Cookrew Cloud credit, and nothing showed how much
 * was left: a turn ended in a 429 and that was the first anyone heard of it.
 * The sandbox asks the gateway with its own pass (cloud/models.ts · usage) and
 * says the answer in its fleet snapshot, so whoever reads the machine reads the
 * credit, and no client ever holds the pass.
 *
 * Asked once a minute while it is on; the last answer stands when an ask
 * fails. `changed` fires only when the numbers moved: the fleet rebuilds then.
 */

export const CREDIT_EVERY_MS = 60_000

export type UsageAnswer = { readonly ok: true; readonly value: ModelUsage } | { readonly ok: false; readonly why: string }

export interface MachineCreditDeps {
  /** Is there a credit to read on this machine (a sandbox with Cookrew Cloud models on)? */
  readonly on: () => boolean
  readonly usage: () => Promise<UsageAnswer>
  readonly changed: () => void
  readonly everyMs?: number
}

export interface MachineCreditReader {
  /** What was last read; null before the first answer and while it is off. */
  read(): MachineCredit | null
  /** Ask now. Never rejects. */
  refresh(): Promise<void>
  /** Ask now and every `everyMs`; returns the stop. */
  start(): () => void
}

const same = (a: MachineCredit | null, b: MachineCredit | null): boolean =>
  a === b || (a !== null && b !== null && a.used === b.used && a.daily === b.daily && a.paused === b.paused)

export function createMachineCredit(deps: MachineCreditDeps): MachineCreditReader {
  let held: MachineCredit | null = null
  let asking = false

  const set = (next: MachineCredit | null): void => {
    if (same(held, next)) return
    held = next
    deps.changed()
  }

  const refresh = async (): Promise<void> => {
    if (asking) return
    if (!deps.on()) return set(null)
    asking = true
    try {
      const answer = await deps.usage().catch((): UsageAnswer => ({ ok: false, why: 'unreached' }))
      // Off since it was asked: nothing is said. An ask that failed keeps the last answer.
      if (!deps.on()) set(null)
      else if (answer.ok) set({ used: answer.value.usedCredit, daily: answer.value.dailyCredit, paused: answer.value.paused })
    } finally {
      asking = false
    }
  }

  return {
    read: () => (deps.on() ? held : null),
    refresh,
    start: () => {
      void refresh()
      const timer = setInterval(() => void refresh(), deps.everyMs ?? CREDIT_EVERY_MS)
      timer.unref?.()
      return () => clearInterval(timer)
    }
  }
}
