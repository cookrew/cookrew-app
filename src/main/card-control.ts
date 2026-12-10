import { CONTROL_MS, type ViewerWho } from '../shared/remote-access'

/**
 * WHO MAY DRIVE A DESKTOP-SESSION-ONLY CARD FROM A REMOTE DEVICE (owner 12-10).
 *
 * A card the person is signing in to on the desktop (desktop-session-cards.ts)
 * is view-only to remote viewers (browser-cast fail-closed, 714a98852). This is
 * the one narrow lift: a paired device may Take control of ONE card for
 * CONTROL_MS, and only then does its cast input reach the real browser. Control
 * is per card and per device, keyed on the viewer identity the pairing already
 * proved (browser-cast.ts · who), never a device id the caller sends. It ends on
 * Stop, on hand-back, or when it expires — and then the card is view-only again.
 *
 * No automatic login, no MFA handling: this only decides whether the person's
 * own taps and keys reach the page they are signing in on.
 */

export interface CardControlHolder {
  /** The paired device that holds control (ViewerWho.key). */
  readonly device: string
  /** Its name, for showing who is controlling. */
  readonly name: string
  /** Control lapses at this time unless taken again. */
  readonly until: number
}

export interface CardControl {
  /** A paired device takes control of a card for CONTROL_MS. Refused for an unnamed/unpaired viewer or the Mac itself. */
  take(cardId: string, who: ViewerWho): { readonly ok: true; readonly until: number } | { readonly ok: false; readonly error: string }
  /** End control of a card (Stop or hand-back); true when something was held. */
  stop(cardId: string): boolean
  /** Does this viewer hold valid, unexpired control of this card? */
  holds(cardId: string, who: ViewerWho): boolean
  /** Who holds control now (for showing it), or null; expired control reads as null. */
  holder(cardId: string): CardControlHolder | null
  /**
   * Why this viewer does NOT hold control of the card, for the input log — and ''
   * when it does hold it. Precise: unnamed viewer, nobody took it, a different
   * device holds it, or the grant expired (with the time). Diagnostic only.
   */
  diagnose(cardId: string, who: ViewerWho): string
}

/** A real, named, remote paired device — the only kind that may hold control. */
function namedDevice(who: ViewerWho): boolean {
  return !who.here && who.key.length > 0 && who.key !== 'unnamed'
}

export function createCardControl(deps: { now?: () => number; ttlMs?: number } = {}): CardControl {
  const now = deps.now ?? Date.now
  const ttl = deps.ttlMs ?? CONTROL_MS
  const held = new Map<string, CardControlHolder>()

  const live = (cardId: string): CardControlHolder | null => {
    const holder = held.get(cardId)
    if (!holder) return null
    if (now() >= holder.until) {
      held.delete(cardId)
      return null
    }
    return holder
  }

  return {
    take(cardId, who) {
      if (!namedDevice(who)) return { ok: false, error: 'Only a paired device can take control of this card.' }
      const until = now() + ttl
      held.set(cardId, { device: who.key, name: who.name, until })
      return { ok: true, until }
    },
    stop: (cardId) => held.delete(cardId),
    holds: (cardId, who) => {
      const holder = live(cardId)
      return holder !== null && namedDevice(who) && holder.device === who.key
    },
    holder: (cardId) => live(cardId),
    // A precise reason for the log (never returns the same '' the held case is).
    diagnose: (cardId, who) => {
      if (who.here) return 'the Mac itself is never a remote viewer'
      if (!namedDevice(who)) return who.key === 'unnamed' || who.key.length === 0 ? 'viewer unnamed (a paired device with a name is required)' : `viewer key not a device (${who.key})`
      const holder = held.get(cardId)
      if (!holder) return 'no one has taken control'
      if (now() >= holder.until) return `control by ${holder.device} expired at ${new Date(holder.until).toISOString()}`
      if (holder.device !== who.key) return `a different device holds control (holder=${holder.device} you=${who.key})`
      return '' // held by this viewer
    }
  }
}
