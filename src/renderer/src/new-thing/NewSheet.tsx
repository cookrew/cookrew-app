import type { ReactNode } from 'react'
import { useSheetEscape } from '../workspace-sheet'
import './new-sheet.css'

export interface NewSource {
  readonly id: string
  readonly name: string
  readonly meta?: string
  readonly icon?: ReactNode
  readonly consequence?: ReactNode
  readonly primary?: string
  readonly refusal?: string
}

interface NewSheetProps {
  readonly title: string
  /** The heading as drawn, when the title's words must keep their case (a workspace's name); else the title in capitals. */
  readonly head?: ReactNode
  /** The primary verb when no source names one. */
  readonly primary?: string
  readonly inDialog?: boolean
  readonly fields?: ReactNode
  readonly sources: readonly NewSource[]
  readonly sourceLabel?: string
  readonly selected: string
  readonly consequence?: ReactNode
  readonly problem?: string | null
  readonly disabled?: boolean
  readonly busy?: boolean
  readonly onSelect: (id: string) => void
  readonly onCancel: () => void
  readonly onPrimary: () => void
}

export function NewSheet({ title, head, primary, inDialog, fields, sources, sourceLabel = 'FROM', selected, consequence, problem, disabled, busy, onSelect, onCancel, onPrimary }: NewSheetProps): React.JSX.Element {
  const choice = sources.find((source) => source.id === selected)
  const reason = problem ?? choice?.refusal
  useSheetEscape(onCancel, !inDialog && !busy)
  return (
    <div className="cr-ws-new cr-new-sheet" role={inDialog ? undefined : 'dialog'} aria-label={inDialog ? undefined : title}>
      <h2 className="cr-ws-new-head">{head ?? title.toUpperCase()}</h2>
      {fields}
      {sources.length > 0 && (
        <div className="cr-ws-template" role="group" aria-label={sourceLabel}>
          <div className="cr-ws-template-head">{sourceLabel}</div>
          {sources.map((source) => (
            <button
              key={source.id}
              type="button"
              aria-pressed={source.id === selected}
              className={`cr-ws-template-item${source.id === selected ? ' active' : ''}`}
              disabled={busy}
              onClick={() => onSelect(source.id)}
            >
              {source.icon}
              <span className="cr-ws-template-name">{source.name}</span>
              {source.meta && <span className="cr-ws-template-meta">{source.meta}</span>}
            </button>
          ))}
        </div>
      )}
      {choice?.consequence && <p className="cr-ws-say">{choice.consequence}</p>}
      {consequence}
      {reason && <p className="cr-ws-say refused" role="alert">{reason}</p>}
      <div className="cr-ws-new-foot">
        <button type="button" className="cr-ws-cancel" disabled={busy} onClick={onCancel}>CANCEL</button>
        <button type="button" className="cr-ws-create" disabled={disabled || busy || Boolean(choice?.refusal)} onClick={onPrimary}>
          {choice?.primary ?? primary ?? 'CREATE'}
        </button>
      </div>
    </div>
  )
}
