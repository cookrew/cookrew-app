import { useEffect, useRef } from 'react'
import type { MonitorInfo } from '../../../shared/monitors'
import { monitoringWord } from '../zoom/ink-status'
import { ageWords } from './deck-words'

/**
 * WHAT AN AGENT IS WATCHING (owner, 2026-11-30). A live monitor is not work:
 * the command it started watches something and wakes the agent when a line
 * matches, so the card waits for news. This is what the state word opens: each
 * live monitor's description, how long it has watched, how many events it has
 * reported and the newest one, and its timeout. Read-only; nothing here acts on
 * the watcher. Esc, its ×, or a press outside closes it.
 */
export function MonitorsPanel({
  monitors,
  subagents = [],
  now,
  onClose
}: {
  monitors: readonly MonitorInfo[]
  /** The subagents it is also parked on, when the word names both. */
  subagents?: readonly { readonly id: string; readonly type: string; readonly latest: string }[]
  now: number
  onClose: () => void
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    const onDown = (e: PointerEvent): void => {
      if (ref.current && e.target instanceof Node && !ref.current.contains(e.target)) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onDown, true)
    }
  }, [onClose])
  return (
    <div ref={ref} className="cr-mon" role="dialog" aria-label="Monitors">
      <header>
        <span>{monitoringWord(monitors.length)}</span>
        <button type="button" onClick={onClose} title="Close (Esc)" aria-label="Close">
          ×
        </button>
      </header>
      <ul>
        {monitors.map((m) => {
          const until = m.timeoutMs !== null ? m.startedAt + m.timeoutMs - now : null
          return (
            <li key={m.id}>
              <b title={m.description}>{m.description}</b>
              <small>
                {ageWords(now - m.startedAt)}
                {m.events > 0 && ` · ${m.events} event${m.events === 1 ? '' : 's'}`}
                {until !== null && until > 0 && ` · ends in ${ageWords(until)}`}
              </small>
              <p>{m.lastEvent ?? 'No event yet.'}</p>
            </li>
          )
        })}
      </ul>
      {subagents.length > 0 && (
        <>
          <div className="cr-mon-sub-title">Also parked on {subagents.length} subagent{subagents.length === 1 ? '' : 's'}</div>
          <ul>
            {subagents.map((s) => (
              <li key={s.id}>
                <b title={s.latest}>{s.type}</b>
                <p>{s.latest || 'Working.'}</p>
              </li>
            ))}
          </ul>
        </>
      )}
      <footer>Watching: its events wake the agent. Nothing here acts on it.</footer>
    </div>
  )
}
