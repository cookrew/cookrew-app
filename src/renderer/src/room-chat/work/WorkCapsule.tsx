import type { Ref } from 'react'
import type { RoomWorkCopy } from './room-work-copy'
import type { WorkCounts } from './room-work-model'

export type PanelView = 'artifacts' | 'agents' | 'waiting'

/**
 * THE CAPSULE AT THE ROOM'S TOP: two ends, each its own press, Artifacts then
 * Agents (the product's order), and apart from them a "needs you" entry while a
 * task waits for a person. Each press only switches the side view: nothing runs,
 * nothing is approved from here.
 */
export function WorkCapsule(props: {
  copy: RoomWorkCopy
  counts: WorkCounts
  /** Whether a waiting task is this person's to decide (says "needs you", else "waiting"). */
  mine: boolean
  open: PanelView | null
  onOpen: (view: PanelView) => void
  agentsRef?: Ref<HTMLButtonElement>
}): React.JSX.Element {
  const { copy, counts, open } = props
  const waitingWord = props.mine ? copy.waiting : copy.waitingOthers
  return (
    <div className="gp-capsule-row" role="toolbar" aria-label={`${copy.artifacts} · ${copy.agents}`}>
      <div className="gp-capsule">
        <button
          type="button"
          className="gp-cap-end gp-cap-artifacts"
          aria-pressed={open === 'artifacts'}
          aria-label={`${copy.artifacts}, ${counts.artifacts}`}
          onClick={() => props.onOpen('artifacts')}>
          <span className="gp-cap-star" aria-hidden="true">
            ✦
          </span>
          <span>{copy.artifacts}</span>
          <b className="gp-cap-count">{counts.artifacts}</b>
        </button>
        <span className="gp-cap-sep" aria-hidden="true" />
        <button
          ref={props.agentsRef}
          type="button"
          className="gp-cap-end gp-cap-agents"
          aria-pressed={open === 'agents'}
          aria-label={`${copy.agents}, ${counts.agents}`}
          onClick={() => props.onOpen('agents')}>
          <span>{copy.agents}</span>
          <b className="gp-cap-count">{counts.agents}</b>
        </button>
      </div>
      {counts.waiting > 0 && (
        <button
          type="button"
          className={`gp-cap-waiting${props.mine ? ' mine' : ''}`}
          aria-pressed={open === 'waiting'}
          aria-label={`${waitingWord}, ${counts.waiting}`}
          onClick={() => props.onOpen('waiting')}>
          <span className="gp-cap-bell" aria-hidden="true">
            ?
          </span>
          <span>{waitingWord}</span>
          <b className="gp-cap-count">{counts.waiting}</b>
        </button>
      )}
    </div>
  )
}
