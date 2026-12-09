import { readFileSync, writeFileSync } from 'node:fs'

/**
 * CARDS WHOSE SESSION LIVES ONLY IN THE DESKTOP BROWSER (owner 12-10).
 *
 * When the person signs in to a card's own Mac browser themselves (a sign-in
 * handoff, browser-handoff.ts · kind 'signin'), that card is marked here the
 * moment the handoff starts, and the mark is PERSISTENT: it outlives the
 * handoff. Handing the card back, the handoff timing out, the phone
 * reconnecting, or the Mac restarting never clears it.
 *
 * That persistence is the fix for a real privacy bug: a guard keyed only on an
 * *active* handoff would reopen the instant the person handed the card back, so
 * the session they had just created on the desktop could be fetched onto the
 * phone. Keyed on this mark instead, the Mac keeps failing closed for the card
 * (card-signin.ts, signin-share.ts) and the phone keeps it on the remote
 * read-only view (native_page.go), until the card itself is gone.
 *
 * The set is kept as a plain JSON array of card ids in userData; it holds no
 * cookies or secrets, only which cards are desktop-session-only.
 */
export interface DesktopSessionCards {
  /** Whether this card's session is desktop-only (persistently marked). */
  has(cardId: string): boolean
  /** Mark a card desktop-session-only (idempotent, persisted at once). */
  add(cardId: string): void
  /** Forget a card (e.g. it was deleted); persisted at once. */
  remove(cardId: string): void
  list(): string[]
}

export interface DesktopSessionCardsDeps {
  /** Where the ids are kept (userData/desktop-session-cards.json). */
  readonly file: string
  readonly log?: (line: string) => void
}

export function createDesktopSessionCards(deps: DesktopSessionCardsDeps): DesktopSessionCards {
  const log = deps.log ?? ((): void => undefined)
  const load = (): Set<string> => {
    try {
      const raw: unknown = JSON.parse(readFileSync(deps.file, 'utf8'))
      return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [])
    } catch {
      return new Set<string>()
    }
  }
  const cards = load()
  const save = (): void => {
    try {
      writeFileSync(deps.file, JSON.stringify([...cards]), { mode: 0o600 })
    } catch (error) {
      log(`[cookrew] desktop-session-cards: not saved: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return {
    has: (cardId) => cards.has(cardId),
    add: (cardId) => {
      if (cards.has(cardId)) return
      cards.add(cardId)
      save()
    },
    remove: (cardId) => {
      if (!cards.delete(cardId)) return
      save()
    },
    list: () => [...cards]
  }
}
