import { useState } from 'react'
import { MarkdownText } from '../../MarkdownText'
import { clockOf } from './room-work-copy'
import { adopted, artifactTitle, deciderOf, decisionsFor, diffLines, latestVersion, mayDecide, type RoomTaskView } from './room-work-model'
import { Decisions } from './TaskCard'
import { DecisionError, ResolutionLine, SourceLinks, StateChip } from './TaskBits'
import { deciding, useWorkScope } from './work-context'

/**
 * AN ARTIFACT, OPENED: its real Markdown, every version, a comparison of any
 * two, who made it and from which thoughts, and the decision its state offers
 * to whoever may make it. Adopting marks the version the room settled on; it
 * publishes nothing.
 */
export function ArtifactView({ view }: { view: RoomTaskView }): React.JSX.Element {
  const scope = useWorkScope()
  const { copy, room, me } = scope
  const { task } = view
  const newest = latestVersion(task)
  const [shown, setShown] = useState<number>(newest?.number ?? 1)
  const [against, setAgainst] = useState<number | null>(null)
  const version = task.versions.find((one) => one.number === shown) ?? newest
  const other = against === null ? null : (task.versions.find((one) => one.number === against) ?? null)
  const allowed = mayDecide(room, task, me)
  const offers = allowed ? decisionsFor(task.state).filter((one) => one !== 'answer') : []
  const sorted = [...task.versions].sort((a, b) => a.number - b.number)
  return (
    <div className="gp-artifact">
      <div className="gp-artifact-meta">
        <h3 className="gp-artifact-title">
          <span className="gp-artifact-mark" aria-hidden="true">
            ✦
          </span>
          {artifactTitle(task)}
        </h3>
        <p className="gp-artifact-facts">
          <StateChip state={task.state} />
          <span>{copy.by(task.agentName)}</span>
          <span>{copy.from(task.requestedBy)}</span>
          {adopted(task) && <span className="gp-adopted">✓ {copy.accept}</span>}
        </p>
        <SourceLinks task={task} />
      </div>
      {sorted.length > 0 && (
        <div className="gp-versions" role="group" aria-label={copy.version(shown)}>
          {sorted.map((one) => (
            <button
              key={one.number}
              type="button"
              className="gp-version-tab"
              aria-pressed={one.number === shown}
              title={clockOf(one.at).full}
              onClick={() => {
                setShown(one.number)
                if (against === one.number) setAgainst(null)
              }}>
              {copy.version(one.number)}
            </button>
          ))}
          {sorted.length > 1 && (
            <label className="gp-compare">
              <span>{copy.compareWith}</span>
              <select className="gp-input gp-select" value={against ?? ''} onChange={(event) => setAgainst(event.target.value === '' ? null : Number(event.target.value))}>
                <option value="">—</option>
                {sorted
                  .filter((one) => one.number !== shown)
                  .map((one) => (
                    <option key={one.number} value={one.number}>
                      {copy.version(one.number)}
                    </option>
                  ))}
              </select>
            </label>
          )}
        </div>
      )}
      {version && other ? (
        <pre className="gp-diff" aria-label={`${copy.compare} ${copy.version(other.number)} → ${copy.version(version.number)}`}>
          {diffLines(other.text, version.text).map((line, i) => (
            <span key={i} className={`gp-diff-${line.kind}`}>
              <span aria-hidden="true">{line.kind === 'add' ? '+ ' : line.kind === 'drop' ? '− ' : '  '}</span>
              {line.text}
              {'\n'}
            </span>
          ))}
        </pre>
      ) : version ? (
        <div className="gp-artifact-body md">
          <MarkdownText source={version.text} />
        </div>
      ) : null}
      {offers.length > 0 && <Decisions view={view} offers={offers} busy={deciding(scope, view)} />}
      {!allowed && task.state === 'waiting_review' && <p className="gp-say">{copy.readOnly(deciderOf(room, task))}</p>}
      <DecisionError view={view} />
      <ResolutionLine task={task} />
      <p className="gp-say gp-quiet">{copy.publishNote}</p>
    </div>
  )
}
