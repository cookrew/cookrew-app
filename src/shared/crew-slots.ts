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

