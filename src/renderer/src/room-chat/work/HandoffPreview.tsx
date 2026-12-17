import { useEffect, useRef, type Ref } from 'react'
import { ROOM_TEXT_MAX } from '../../../../shared/room'
import type { ChatError } from '../../../../shared/room-chat'
import { ROOM_WORK_SOURCES_MAX } from '../../../../shared/room-work'
import { clockOf, refusalOf } from './room-work-copy'
import type { WorkMessage } from './room-work-model'
import { useWorkScope } from './work-context'

/** What a handoff says before it starts; kept through a failure so nothing is typed twice. */
export interface HandoffDraft {
  readonly instruction: string
  readonly agentId: string
  readonly expected: string
}

/**
 * BEFORE AN AGENT STARTS: the quoted words as they were said and by whom (each
 * can be dropped), one line of what to make, which agent, what to expect, and
 * who will see it. Only the quoted lines go; the agent's own reading of them
 * comes later, apart. Start says "Submitting…" at once; a refusal keeps all of it.
 */
export function HandoffPreview(props: {
  quotes: readonly WorkMessage[]
  draft: HandoffDraft
  onDraft: (draft: HandoffDraft) => void
  onRemove: (id: number) => void
  onCancel: () => void
  onStart: () => void
  sending: boolean
  error: ChatError | null
  startRef?: Ref<HTMLButtonElement>
}): React.JSX.Element {
  const { copy, room } = useWorkScope()
  const agents = room.workAgents ?? []
  const first = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    first.current?.focus({ preventScroll: true })
  }, [])
  const { draft } = props
  const tooMany = props.quotes.length > ROOM_WORK_SOURCES_MAX
  const noExpected = draft.expected.trim() === ''
  const ready = props.quotes.length > 0 && !tooMany && !noExpected && draft.agentId !== '' && !props.sending
  return (
    <section
      className="gp-handoff"
      role="dialog"
      aria-modal="false"
      aria-label={copy.previewTitle}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !props.sending) {
          event.stopPropagation()
          props.onCancel()
        }
      }}>
      <header className="gp-handoff-head">
        <h2 className="gp-panel-title">{copy.previewTitle}</h2>
        <button type="button" className="gp-btn gp-btn-icon" aria-label={copy.cancel} disabled={props.sending} onClick={props.onCancel}>
          ×
        </button>
      </header>
      <form
        className="gp-handoff-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (ready) props.onStart()
        }}>
        <fieldset className="gp-field">
          <legend>{copy.quotes}</legend>
          <ul className="gp-quotes">
            {props.quotes.map((quote) => (
              <li key={quote.id} className="gp-quote">
                <blockquote>
                  <small>
                    @{quote.author.username} · {clockOf(quote.at).short}
                  </small>
                  {quote.text}
                </blockquote>
                <button
                  type="button"
                  className="gp-btn gp-btn-icon"
                  aria-label={`${copy.removeQuote}: @${quote.author.username}`}
                  disabled={props.sending}
                  onClick={() => props.onRemove(quote.id)}>
                  −
                </button>
              </li>
            ))}
          </ul>
        </fieldset>
        <label className="gp-field">
          <span>{copy.instruction}</span>
          <textarea
            ref={first}
            className="gp-input gp-textarea"
            rows={2}
            maxLength={ROOM_TEXT_MAX}
            placeholder={copy.instructionHint}
            value={draft.instruction}
            disabled={props.sending}
            onChange={(event) => props.onDraft({ ...draft, instruction: event.target.value })}
          />
        </label>
        <div className="gp-field-row">
          <label className="gp-field">
            <span>{copy.agent}</span>
            <select className="gp-input gp-select" value={draft.agentId} disabled={props.sending} onChange={(event) => props.onDraft({ ...draft, agentId: event.target.value })}>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </label>
          <label className="gp-field">
            <span>{copy.expected}</span>
            <input
              className="gp-input"
              maxLength={256}
              value={draft.expected}
              disabled={props.sending}
              onChange={(event) => props.onDraft({ ...draft, expected: event.target.value })}
            />
          </label>
        </div>
        <p className="gp-scope">
          <span aria-hidden="true">◎ </span>
          {copy.scope(room.workspace, room.members.length)}
        </p>
        {(tooMany || noExpected) && <p className="gp-say gp-say-error">{tooMany ? copy.tooMany(ROOM_WORK_SOURCES_MAX) : copy.needExpected}</p>}
        {props.error !== null && (
          <p className="gp-say gp-say-error" role="alert">
            {refusalOf(copy, props.error, () => copy.failed)}
          </p>
        )}
        <div className="gp-decision-row gp-handoff-acts">
          <button type="button" className="gp-btn gp-btn-quiet" disabled={props.sending} onClick={props.onCancel}>
            {copy.cancel}
          </button>
          <button ref={props.startRef} type="submit" className="gp-btn gp-btn-primary" disabled={!ready} aria-live="polite">
            {props.sending ? copy.starting : props.error !== null ? copy.retry : copy.start}
          </button>
        </div>
      </form>
    </section>
  )
}
