import { ACTIVE, artifactTitle, decisionsFor, latestVersion, mayDecide, type RoomTaskView } from './room-work-model'
import { TaskCard } from './TaskCard'
import { StateChip } from './TaskBits'
import { decide, deciding, useWorkScope } from './work-context'

/** The room's artifacts: name, version, maker, source thoughts and state; a press opens one. */
export function ArtifactsList({ tasks }: { tasks: readonly RoomTaskView[] }): React.JSX.Element {
  const { copy, openArtifact, jumpTo } = useWorkScope()
  if (tasks.length === 0) return <p className="gp-empty">{copy.noArtifacts}</p>
  return (
    <ul className="gp-list">
      {[...tasks].reverse().map((view) => {
        const { task } = view
        const newest = latestVersion(task)
        return (
          <li key={task.id} className="gp-list-row">
            <button type="button" className="gp-list-main" onClick={() => openArtifact(task.id)}>
              <span className="gp-artifact-mark" aria-hidden="true">
                ✦
              </span>
              <b>{artifactTitle(task)}</b>
              {newest && <span className="gp-version">{copy.version(newest.number)}</span>}
            </button>
            <p className="gp-list-facts">
              <StateChip state={task.state} />
              <span>{copy.by(task.agentName)}</span>
              {task.sourceIds.length > 0 && (
                <button type="button" className="gp-link" onClick={() => jumpTo(task.sourceIds[0])}>
                  {copy.sources(task.sourceIds.length)}
                </button>
              )}
            </p>
          </li>
        )
      })}
    </ul>
  )
}

/** Who works, on what, how far, and where it is stuck; back to the source, the artifact, or stop and retry. */
export function AgentsList({ tasks }: { tasks: readonly RoomTaskView[] }): React.JSX.Element {
  const scope = useWorkScope()
  const { copy, room } = scope
  const agents = room.workAgents ?? []
  if (agents.length === 0) return <p className="gp-empty">{copy.noAgents}</p>
  return (
    <ul className="gp-list">
      {agents.map((agent) => {
        const mine = tasks.filter((view) => view.task.agentId === agent.id)
        const active = mine.filter((view) => ACTIVE.has(view.task.state))
        const shown = active.length > 0 ? active : mine.slice(-1)
        return (
          <li key={agent.id} className="gp-list-row">
            <p className="gp-agent-line">
              <span className="gp-agent-dot" aria-hidden="true">
                ✦
              </span>
              <b>{agent.name}</b>
              <small>{active.length === 0 ? copy.idle : agent.status}</small>
            </p>
            {shown.map((view) => (
              <AgentTask key={view.task.id} view={view} />
            ))}
          </li>
        )
      })}
    </ul>
  )
}

function AgentTask({ view }: { view: RoomTaskView }): React.JSX.Element {
  const scope = useWorkScope()
  const { copy, room, me } = scope
  const { task } = view
  const stuck = task.state === 'waiting_input' ? task.question?.text : task.state === 'failed' ? task.error : undefined
  const offers = mayDecide(room, task, me) ? decisionsFor(task.state).filter((one) => one === 'stop' || one === 'retry') : []
  const busy = deciding(scope, view)
  return (
    <div className="gp-agent-task">
      <p className="gp-list-facts">
        <StateChip state={task.state} />
        <span className="gp-agent-task-words">{task.instruction}</span>
      </p>
      {stuck && <p className="gp-say">{stuck}</p>}
      <div className="gp-decision-row">
        <button type="button" className="gp-btn gp-btn-quiet" onClick={() => scope.jumpTo(view.anchorId)}>
          {copy.toTask}
        </button>
        {task.sourceIds.length > 0 && (
          <button type="button" className="gp-btn gp-btn-quiet" onClick={() => scope.jumpTo(task.sourceIds[0])}>
            {copy.source}
          </button>
        )}
        {task.versions.length > 0 && (
          <button type="button" className="gp-btn gp-btn-quiet" onClick={() => scope.openArtifact(task.id)}>
            {copy.openArtifact}
          </button>
        )}
        {offers.map((decision) => (
          <button key={decision} type="button" className="gp-btn gp-btn-quiet" disabled={busy} onClick={() => void decide(scope, view, decision)}>
            {decision === 'retry' ? copy.retry : copy.stopTask}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Everything waiting for a person, each its own card: the same card as in the thread. */
export function WaitingList({ tasks }: { tasks: readonly RoomTaskView[] }): React.JSX.Element {
  const { copy, jumpTo } = useWorkScope()
  if (tasks.length === 0) return <p className="gp-empty">{copy.noWaiting}</p>
  return (
    <ul className="gp-list">
      {tasks.map((view) => (
        <li key={view.task.id} className="gp-list-row">
          <TaskCard view={view} compact />
          <button type="button" className="gp-link" onClick={() => jumpTo(view.anchorId)}>
            {copy.toTask} ↩
          </button>
        </li>
      ))}
    </ul>
  )
}
