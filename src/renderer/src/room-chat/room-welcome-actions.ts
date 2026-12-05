/**
 * WHERE A WELCOME STEP'S PRESS LANDS in the member's canvas (MemberRoomView.tsx):
 * the card it names, brought into view, and the one thing on it to use given
 * the focus — a note's words, a browser's address (only on a browser this
 * member may use), else the card itself. The cards say their kind
 * (data-card-kind, MemberCards.tsx), so nothing here knows their layout.
 */

interface Focusable {
  focus(options?: FocusOptions): void
  scrollIntoView(options?: ScrollIntoViewOptions): void
}

const FIRST_USE: Record<'note' | 'browser', string> = {
  note: 'textarea',
  browser: 'input'
}

/** True when the card was there to go to. */
export function focusMemberCard(root: ParentNode, kind: 'note' | 'browser'): boolean {
  const card = root.querySelector(`[data-card-kind="${kind}"]`) as Focusable | null
  if (card === null) return false
  card.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  const use = root.querySelector(`[data-card-kind="${kind}"] ${FIRST_USE[kind]}`) as Focusable | null
  ;(use ?? card).focus({ preventScroll: true })
  return true
}
