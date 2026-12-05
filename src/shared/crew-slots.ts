/**
 * WHERE AN AGENT STANDS IN THE CREW, BY HAND (owner 2026-11-12: "swap places
 * to change how the prism is worked out"; 2026-12-05: kept on the machine, so
 * the desktop, the console and a phone show one arrangement). The crew is laid
 * out by its ties (zoom-layout.ts · crewRows); a drag of one face onto another
 * swaps their places. Kept in the workspace (WorkspaceState.crewSlots) as which
 * agent stands in whose laid-out place: an agent added later takes its own
 * place, and one that has gone leaves its swap behind without a gap.
 *
 * Pure: the daemon swaps (store.ts · swapCrew), the views lay out (withSlots).
 * native/app/zoom/slots.go is the Go app's copy, checked against this one.
 */

export type Slots = Readonly<Record<string, string>>

/**
 * The places the laid-out crew becomes: each agent at the place its slot names
 * when both are here, the rest at their own, and an agent whose own place a
 * swap has taken (its partner gone) at a place left free. One agent a place.
 */
export function withSlots<P>(at: Readonly<Record<string, P>>, slots: Slots): Record<string, P> {
  const ids = Object.keys(at)
  const place = new Map<string, string>()
  const used = new Set<string>()
  for (const [id, slot] of Object.entries(slots)) {
    if (!at[id] || !at[slot] || used.has(slot) || place.has(id)) continue
    place.set(id, slot)
    used.add(slot)
  }
  for (const id of ids) {
    if (place.has(id) || used.has(id)) continue
    place.set(id, id)
    used.add(id)
  }
  const free = ids.filter((id) => !used.has(id))
  for (const id of ids) if (!place.has(id)) place.set(id, free.shift() ?? id)
  return Object.fromEntries(ids.map((id) => [id, at[place.get(id) ?? id]]))
}

/** Swaps where two agents stand, from wherever they stand now. */
export function swapped(slots: Slots, a: string, b: string): Record<string, string> {
  const next: Record<string, string> = { ...slots }
  const sa = slots[a] ?? a
  const sb = slots[b] ?? b
  if (sb === a) delete next[a]
  else next[a] = sb
  if (sa === b) delete next[b]
  else next[b] = sa
  return next
}

/** The swaps of agents still in the crew: one gone takes its swap with it, its partner back to its own place. */
export function slotsAmong(slots: Slots, ids: ReadonlySet<string>): Record<string, string> {
  return Object.fromEntries(Object.entries(slots).filter(([id, slot]) => ids.has(id) && ids.has(slot) && id !== slot))
}

/** A workspace's swaps as read from a file or a feed: string to string only, never more than its agents. */
export function slotsOf(raw: unknown, cap = 4096): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [id, slot] of Object.entries(raw as Record<string, unknown>).slice(0, cap)) {
    if (typeof slot === 'string' && id !== '' && slot !== '' && id !== slot) out[id] = slot
  }
  return out
}
