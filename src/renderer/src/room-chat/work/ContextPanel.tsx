import { useEffect, useRef } from 'react'
import { ArtifactView } from './ArtifactView'
import { artifactsOf, waitingOf, type RoomTaskView } from './room-work-model'
import type { PanelView } from './WorkCapsule'
import { AgentsList, ArtifactsList, WaitingList } from './WorkLists'
import { useWorkScope } from './work-context'

export type PanelOpen = { readonly kind: PanelView } | { readonly kind: 'artifact'; readonly taskId: string; readonly from: PanelView | null }

/**
 * THE ROOM'S CONTEXT, BESIDE IT: on a desk, a panel next to the conversation
 * (the feed, its draft, its selection and its scroll stay as they are); on a
 * phone the same panel is a sheet from the bottom (room-work.css). Its heading
 * takes the focus when it opens; Escape and Close give it back.
 */
export function ContextPanel(props: { open: PanelOpen; tasks: readonly RoomTaskView[]; onClose: () => void; onBack: (to: PanelView) => void }): React.JSX.Element {
  const { copy } = useWorkScope()
  const { open, tasks } = props
  const heading = useRef<HTMLHeadingElement>(null)
  const artifact = open.kind === 'artifact' ? (tasks.find((view) => view.task.id === open.taskId) ?? null) : null
  const title = open.kind === 'agents' ? copy.agents : open.kind === 'waiting' ? copy.waiting : copy.artifacts
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [open.kind, artifact?.task.id])
  return (
    <aside
      className="gp-panel"
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        props.onClose()
      }}>
      <header className="gp-panel-head">
        {open.kind === 'artifact' && (
          <button type="button" className="gp-btn gp-btn-icon" aria-label={copy.back} onClick={() => props.onBack(open.from ?? 'artifacts')}>
            ‹
          </button>
        )}
        <h2 ref={heading} tabIndex={-1} className="gp-panel-title">
          {title}
        </h2>
        <button type="button" className="gp-btn gp-btn-icon" aria-label={copy.close} onClick={props.onClose}>
          ×
        </button>
      </header>
      <div className="gp-panel-body">
        {open.kind === 'artifacts' && <ArtifactsList tasks={artifactsOf(tasks)} />}
        {open.kind === 'agents' && <AgentsList tasks={tasks} />}
        {open.kind === 'waiting' && <WaitingList tasks={waitingOf(tasks)} />}
        {open.kind === 'artifact' && (artifact ? <ArtifactView view={artifact} /> : <p className="gp-empty">{copy.noArtifacts}</p>)}
      </div>
    </aside>
  )
}
