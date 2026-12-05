import { SNOOZE_MS, type HitlMark } from '../../../shared/hitl-book'

/**
 * MARK READ AND LATER, BESIDE THE CARD'S × (owner, 2026-12-05: a minimize
 * button to deal with it later, a read button to clear its HITL state, next to
 * the agent card's small round close button). An agent's
 * card from the bar wears two more round buttons, the ×'s size, left of it:
 * ✓ then – then ×. MyGo draws the same three in the same order.
 *
 *   ✓  Mark read   clears why it is here: a reply read (the tracker's, as
 *                  opening it does), a wait dismissed (that wait only: a new
 *                  one brings the face back)
 *   –  Later      its face put off for SNOOZE_MS, or until something new
 *                  happens to it (a new wait, a new reply)
 *
 * Both name the reason by its start, the fleet's phaseSince on that agent's
 * machine (shared/fleet.ts; this machine's: bar-phases.ts): the value MyGo
 * writes too, so the two agree on which wait a mark clears. Where that start is
 * not known, neither is shown.
 * Each closes the card after.
 */

/** Why an agent's face is in the bar, and since when (its machine's phaseSince). */
export interface FaceReason {
  readonly why: 'waiting' | 'reply'
  readonly since: number | null
}

export interface MarkActions {
  readonly onRead: () => void
  readonly onLater: () => void
}

export interface MarkDeps {
  /** The reply read, on its own machine (cookrew().turnSeen, remote-open.ts · readRemoteReply). */
  readReply: () => void
  /** Marks written to that agent's machine (bar-seen.ts). */
  write: (marks: HitlMark[]) => void
  close: () => void
  now: () => number
}

/** What ✓ and – do for this agent's face; null when its reason's start is unknown (no buttons). */
export function agentMarks(id: string, reason: FaceReason | undefined, deps: MarkDeps): MarkActions | null {
  if (!reason || reason.since === null) return null
  const at = reason.since
  return {
    onRead: () => {
      if (reason.why === 'reply') deps.readReply()
      else deps.write([{ kind: 'read', what: 'wait', id, at }])
      deps.close()
    },
    onLater: () => {
      deps.write([{ kind: 'snooze', what: 'agent', id, at, until: deps.now() + SNOOZE_MS }])
      deps.close()
    }
  }
}

/** Where the two are drawn: the card plate (beside its remove ×), a waiting card's head, a read-only card's head. */
export type MarksLook = 'plate' | 'wait' | 'away'

const CLASS: Record<MarksLook, string> = { plate: 'zv-hitl-mark', wait: 'wc-card-hitl', away: 'zv-hitl-mark' }

/** ✓ and –, in that order, before the card's ×; nothing without actions. A plain function: its tree is pressed in tests. */
export function HitlMarkButtons({ name, actions, look }: { name: string; actions: MarkActions | null | undefined; look: MarksLook }): React.JSX.Element | null {
  if (!actions) return null
  const cls = CLASS[look]
  return (
    <>
      <button type="button" className={`${cls} read`} aria-label="Mark read" title={`Mark ${name} read`} onClick={actions.onRead}>
        ✓
      </button>
      <button type="button" className={`${cls} later`} aria-label="Later" title="Later: back in 30 minutes, or sooner when something new happens" onClick={actions.onLater}>
        –
      </button>
    </>
  )
}
