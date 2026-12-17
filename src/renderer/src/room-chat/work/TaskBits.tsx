import { chatErrorSentence } from '../../../../shared/room-chat'
import type { RoomTask } from '../../../../shared/room-work'
import { clockOf, decisionWord, refusalOf } from './room-work-copy'
import type { RoomTaskView, TaskState } from './room-work-model'
import { decisionError, useWorkScope } from './work-context'

/** A state as icon AND words: never colour alone. */
const ICONS: Record<TaskState, string> = {
  queued: '…',
  running: '◐',
  waiting_input: '?',
  waiting_review: '◇',
  done: '✓',
  failed: '!',
  cancelled: '×'
}

export function StateChip({ state }: { state: TaskState }): React.JSX.Element {
  const { copy } = useWorkScope()
  return (
    <span className={`gp-state gp-state-${state}`}>
      <span aria-hidden="true">{ICONS[state]}</span>
      {copy.state[state]}
    </span>
  )
}

/** The thoughts a task was made from, each a press back to where it was said. */
export function SourceLinks({ task }: { task: RoomTask }): React.JSX.Element | null {
  const { copy, byId, jumpTo } = useWorkScope()
  if (task.sourceIds.length === 0) return null
  return (
    <div className="gp-sources" aria-label={copy.sources(task.sourceIds.length)}>
      <span className="gp-sources-label">{copy.source}</span>
      {task.sourceIds.map((id) => {
        const said = byId.get(id)
        const words = said ? said.text.replace(/\s+/g, ' ') : `#${id}`
        return (
          <button key={id} type="button" className="gp-source" onClick={() => jumpTo(id)}>
            {said && <b>@{said.author.username}</b>}
            <span>{words.length > 36 ? `${words.slice(0, 35)}…` : words}</span>
          </button>
        )
      })}
    </div>
  )
}

/** Who settled it, what they chose and when: the same line for everyone in the room. */
export function ResolutionLine({ task }: { task: RoomTask }): React.JSX.Element | null {
  const { copy } = useWorkScope()
  const done = task.resolution
  if (!done) return null
  const at = clockOf(done.at)
  const sentence = done.decision === 'accept' ? copy.adoptedBy(done.by, at.short) : copy.resolvedBy(done.by, decisionWord(copy, done.decision), at.short)
  return (
    <p className="gp-resolution" title={at.full}>
      <span aria-hidden="true">✓ </span>
      {sentence}
    </p>
  )
}

/** A decision the sandbox refused, said in words. */
export function DecisionError({ view }: { view: RoomTaskView }): React.JSX.Element | null {
  const scope = useWorkScope()
  const error = decisionError(scope, view)
  if (error === null) return null
  return (
    <p className="gp-say gp-say-error" role="alert">
      {refusalOf(scope.copy, error, (other) => chatErrorSentence(other, scope.room.owner))}
    </p>
  )
}
