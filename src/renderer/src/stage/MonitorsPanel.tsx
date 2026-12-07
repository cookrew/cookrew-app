import { useEffect, useRef } from 'react'
import type { MonitorInfo } from '../../../shared/monitors'
import { monitoringWord, shellRunningWord } from '../zoom/ink-status'
import { ageWords } from './deck-words'

/** The agent's live monitors and background shells, opened from its status word. */
export function MonitorsPanel({
  monitors,
  subagents = [],
  now,
  trigger,
  onClose
}: {
  monitors: readonly MonitorInfo[]
  /** The subagents it is also parked on, when the word names both. */
  subagents?: readonly { readonly id: string; readonly type: string; readonly latest: string }[]
  now: number
  trigger?: React.RefObject<HTMLButtonElement | null>
  onClose: () => void
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const watches = monitors.filter((task) => task.kind !== 'shell')
  const shells = monitors.filter((task) => task.kind === 'shell')
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    const onDown = (e: PointerEvent): void => {
      if (e.target instanceof Node && !ref.current?.contains(e.target) && !trigger?.current?.contains(e.target)) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onDown, true)
    }
  }, [onClose, trigger])
  return (
    <div ref={ref} className="cr-mon" role="dialog" aria-label={shells.length ? 'Background activity' : 'Monitors'}>
      <header>
        <span>{watches.length ? monitoringWord(watches.length) : shellRunningWord(shells.length)}</span>
        <button type="button" onClick={onClose} title="Close (Esc)" aria-label="Close">
          ×
        </button>
      </header>
      {watches.length > 0 && (
        <ul>
          {watches.map((m) => {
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
      )}
      {shells.length > 0 && (
        <>
          {watches.length > 0 && <div className="cr-mon-sub-title">{shellRunningWord(shells.length)}</div>}
          <ul>
            {shells.map((task) => (
              <li key={task.id}>
                <b title={task.description}>{task.description}</b>
                <small>{ageWords(now - task.startedAt)}</small>
              </li>
            ))}
          </ul>
        </>
      )}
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
      {watches.length > 0 && <footer>Watching: its events wake the agent. Nothing here acts on it.</footer>}
    </div>
  )
}
