import { useId, useState } from 'react'
import { ROOM_TEXT_MAX } from '../../../../shared/room'
import { MarkdownText } from '../../MarkdownText'
import { adopted, artifactTitle, deciderOf, decisionsFor, latestVersion, mayDecide, type Decision, type RoomTaskView } from './room-work-model'
import { DecisionError, ResolutionLine, SourceLinks, StateChip } from './TaskBits'
import { decide, deciding, useWorkScope } from './work-context'

/**
 * ONE TASK, ONE CARD, IN PLACE (gulpill shared room): it stands where the task
 * was first said and is updated there by every snapshot, never repeated down
 * the feed. A task that needs a person says who asks, who decides and what
 * happens next, and offers exactly that decision: options or words for a
 * question, accept / request changes / not now for a review.
 */
export function TaskCard({ view, compact = false }: { view: RoomTaskView; compact?: boolean }): React.JSX.Element {
  const scope = useWorkScope()
  const { copy, room, me } = scope
  const { task } = view
  const latest = latestVersion(task)
  const allowed = mayDecide(room, task, me)
  const offers = allowed ? decisionsFor(task.state) : []
  const busy = deciding(scope, view)
  const waiting = task.state === 'waiting_input' || task.state === 'waiting_review'
  const headId = useId()
  return (
    <article
      className={`gp-task gp-task-${task.state}${compact ? ' compact' : ''}`}
      data-room-message={compact ? undefined : view.anchorId}
      data-task-id={task.id}
      tabIndex={-1}
      aria-labelledby={headId}
      aria-busy={busy || undefined}>
      <header className="gp-task-head">
        <span className="gp-agent-dot" aria-hidden="true">
          ✦
        </span>
        <b id={headId}>{task.agentName}</b>
        <StateChip state={task.state} />
        <small className="gp-task-from">{copy.from(task.requestedBy)}</small>
      </header>
      <p className="gp-task-instruction">{task.instruction}</p>
      {!compact && <SourceLinks task={task} />}
      {waiting && (
        <p className="gp-task-who">
          <span>{copy.decides(deciderOf(room, task))}</span>
          <span className="gp-task-next">{copy.next[task.state as 'waiting_input' | 'waiting_review']}</span>
        </p>
      )}
      {task.state === 'waiting_input' && task.question && (
        <div className="gp-question" role="group" aria-label={copy.asks(task.agentName)}>
          <p className="gp-question-ask">
            <small>{copy.asks(task.agentName)}</small>
            {task.question.text}
          </p>
          {allowed && <AnswerBox view={view} options={task.question.options} busy={busy} />}
        </div>
      )}
      {latest !== null && (
        <div className="gp-artifact-peek">
          <div className="gp-artifact-peek-head">
            <span className="gp-artifact-mark" aria-hidden="true">
              ✦
            </span>
            <b>{artifactTitle(task)}</b>
            <span className="gp-version">{copy.version(latest.number)}</span>
            {adopted(task) && <span className="gp-adopted">✓ {copy.accept}</span>}
          </div>
          <div className="gp-artifact-peek-body md">
            <MarkdownText source={latest.text.length > 1200 ? `${latest.text.slice(0, 1200)}…` : latest.text} />
          </div>
          <button type="button" className="gp-btn gp-btn-quiet" onClick={() => scope.openArtifact(task.id)}>
            {copy.openArtifact}
          </button>
        </div>
      )}
      {task.state === 'failed' && task.error && (
        <p className="gp-say gp-say-error">
          <span aria-hidden="true">! </span>
          {task.error}
        </p>
      )}
      {offers.length > 0 && <Decisions view={view} offers={offers.filter((one) => one !== 'answer')} busy={busy} />}
      {!allowed && waiting && <p className="gp-say">{copy.readOnly(deciderOf(room, task))}</p>}
      <DecisionError view={view} />
      <ResolutionLine task={task} />
    </article>
  )
}

/** A question's options, and words of one's own. */
function AnswerBox({ view, options, busy }: { view: RoomTaskView; options: readonly string[]; busy: boolean }): React.JSX.Element {
  const scope = useWorkScope()
  const [text, setText] = useState('')
  const answer = (words: string): void => void decide(scope, view, 'answer', words)
  return (
    <div className="gp-answer">
      {options.length > 0 && (
        <div className="gp-options">
          {options.map((option) => (
            <button key={option} type="button" className="gp-btn gp-btn-option" disabled={busy} onClick={() => answer(option)}>
              {option}
            </button>
          ))}
        </div>
      )}
      <form
        className="gp-inline-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (text.trim() !== '') answer(text)
        }}>
        <input
          className="gp-input"
          value={text}
          maxLength={ROOM_TEXT_MAX}
          placeholder={scope.copy.answerHint}
          aria-label={scope.copy.answerHint}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="gp-btn gp-btn-primary" disabled={busy || text.trim() === ''}>
          {busy ? scope.copy.sending : scope.copy.answer}
        </button>
      </form>
    </div>
  )
}

/** Accept, request changes (with words), not now, stop or retry: what this state offers, once each. */
export function Decisions({ view, offers, busy }: { view: RoomTaskView; offers: readonly Decision[]; busy: boolean }): React.JSX.Element | null {
  const scope = useWorkScope()
  const { copy } = scope
  const [revising, setRevising] = useState(false)
  const [text, setText] = useState('')
  if (offers.length === 0) return null
  const label = (decision: Decision): string => {
    if (decision === 'accept') return copy.accept
    if (decision === 'revise') return view.task.state === 'done' ? copy.continueRevise : copy.revise
    if (decision === 'retry') return copy.retry
    return view.task.state === 'waiting_review' || view.task.state === 'waiting_input' ? copy.stop : copy.stopTask
  }
  return (
    <div className="gp-decisions">
      <div className="gp-decision-row">
        {offers.map((decision) => (
          <button
            key={decision}
            type="button"
            className={`gp-btn ${decision === 'accept' || decision === 'retry' ? 'gp-btn-primary' : 'gp-btn-quiet'}`}
            disabled={busy}
            aria-expanded={decision === 'revise' ? revising : undefined}
            onClick={() => (decision === 'revise' ? setRevising((now) => !now) : void decide(scope, view, decision))}>
            {busy && decision !== 'revise' ? copy.sending : label(decision)}
          </button>
        ))}
      </div>
      {revising && (
        <form
          className="gp-inline-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (text.trim() === '') return
            void decide(scope, view, 'revise', text).then((answer) => {
              if (answer?.ok) {
                setText('')
                setRevising(false)
              }
            })
          }}>
          <textarea
            className="gp-input gp-textarea"
            value={text}
            rows={2}
            maxLength={ROOM_TEXT_MAX}
            placeholder={copy.reviseHint}
            aria-label={copy.reviseHint}
            disabled={busy}
            onChange={(event) => setText(event.target.value)}
          />
          <button type="submit" className="gp-btn gp-btn-primary" disabled={busy || text.trim() === ''}>
            {busy ? copy.sending : copy.revise}
          </button>
        </form>
      )}
    </div>
  )
}
