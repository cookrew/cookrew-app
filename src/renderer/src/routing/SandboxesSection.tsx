import { useCallback, useEffect, useRef, useState } from 'react'
import { cookrew } from '../api'
import { SANDBOX_STEP_WORDS, SANDBOX_TASK_MAX, SANDBOX_WORDS_MAX } from '../../../shared/sandbox'
import { createOn, destroyOn, readSandboxHosts, SANDBOX_HOST_COPY as COPY, type SandboxApi, type SandboxHostView } from './sandbox-hosts'
import { SandboxRoomControls } from '../room/SandboxRoomControls'
import { Section } from '../launch-section'
import './devices-guide.css'

/**
 * SANDBOXES, UNDER YOUR COMPUTERS (2026-11-29): for each machine of the account
 * that makes sandbox devices, its sandboxes with how far each got, a Remove on
 * each, and New sandbox with an optional first task. Nothing is drawn where no
 * machine makes any.
 */

/** How often the list is read again while it is on screen: a new sandbox walks its steps in about a minute. */
const READ_EVERY_MS = 5_000

function HostBlock({ host, api, onChanged }: { host: SandboxHostView; api: SandboxApi; onChanged: () => void }): React.JSX.Element {
  const [task, setTask] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const act = async (key: string, work: () => Promise<string | null>): Promise<void> => {
    setBusy(key)
    setProblem(null)
    const why = await work()
    setBusy(null)
    setProblem(why)
    if (why === null && key === 'create') setTask('')
    onChanged()
  }
  return (
    <div className="cr-devices-step cr-sandbox-host" data-host={host.machineId}>
      <b>{COPY.on(host.name)}</b>
      {host.problem && <small className="cr-routing-bad">{host.problem}</small>}
      {host.rows.length === 0 && !host.problem && <small>{COPY.none}</small>}
      {host.rows.map((row) => (
        <div key={row.sandboxId} className="cr-devices-use" data-sandbox={row.sandboxId}>
          <span>
            <b>{row.name}</b> <small>{row.noAnswer ? COPY.noAnswer : SANDBOX_STEP_WORDS[row.step ?? 'starting']}</small>
          </span>
          {row.deviceId && <SandboxRoomControls api={api} deviceId={row.deviceId} name={row.name} />}
          <button type="button" className="cr-routing-btn" disabled={busy !== null} onClick={() => void act(row.sandboxId, () => destroyOn(api, host, row.sandboxId))}>
            {busy === row.sandboxId ? COPY.removing : COPY.remove}
          </button>
          {/* The sandbox wrote these words itself: shown quoted, as its own, never as this app's (review L10). */}
          {row.error && (
            <small className="cr-routing-bad">
              {COPY.says(row.name)} <q className="cr-sandbox-words">{row.error.slice(0, SANDBOX_WORDS_MAX)}</q>
            </small>
          )}
        </div>
      ))}
      <div className="cr-devices-use">
        <input className="cr-sandbox-task" type="text" value={task} maxLength={SANDBOX_TASK_MAX} placeholder={COPY.task} aria-label={COPY.task} onChange={(e) => setTask(e.target.value)} />
        <button type="button" className="cr-routing-btn primary" disabled={busy !== null} onClick={() => void act('create', () => createOn(api, host, { firstTask: task }))}>
          {busy === 'create' ? COPY.creating : COPY.create}
        </button>
      </div>
      {problem && (
        <small className="cr-routing-bad" role="alert">
          {problem}
        </small>
      )}
    </div>
  )
}

/** How many sandboxes the hosts hold, in a few words, for the folded row. */
export function sandboxCount(hosts: readonly SandboxHostView[]): string {
  const n = hosts.reduce((sum, host) => sum + host.rows.length, 0)
  return n === 0 ? COPY.none : `${n} running`
}

export function SandboxesView({ hosts, api, onChanged, variant = 'guide' }: { hosts: readonly SandboxHostView[]; api: SandboxApi; onChanged: () => void; variant?: 'guide' | 'sheet' }): React.JSX.Element | null {
  if (hosts.length === 0) return null
  const blocks = hosts.map((host) => <HostBlock key={host.machineId} host={host} api={api} onChanged={onChanged} />)
  // Launch settings: a section head and one folded row; the hosts' blocks open under it.
  if (variant === 'sheet') {
    return (
      <section className="cr-devices cr-sandboxes ls-sandboxes" aria-label={COPY.head}>
        <Section title={COPY.head} />
        <details className="ls-group ls-fold-row">
          <summary className="ls-row">
            <span className="ls-row-label">{hosts.map((host) => host.name).join(', ')}</span>
            <small>{sandboxCount(hosts)}</small>
          </summary>
          <div className="ls-fold-body">
            <p className="gs-hint">{COPY.lede}</p>
            {blocks}
          </div>
        </details>
      </section>
    )
  }
  return (
    <section className="cr-devices cr-sandboxes" aria-label={COPY.head}>
      <div className="cr-routing-seg">{COPY.head}</div>
      <p className="small">{COPY.lede}</p>
      {blocks}
    </section>
  )
}

/** Every machine is asked again this seldom; the hosts found, every READ_EVERY_MS. */
const FIND_EVERY_MS = 60_000

/** Absent where this bridge can neither list its own sandboxes nor call another machine. */
export function SandboxesSection({ variant = 'guide' }: { variant?: 'guide' | 'sheet' } = {}): React.JSX.Element | null {
  const [api] = useState<SandboxApi | null>(() => (typeof window === 'undefined' ? null : (cookrew() as SandboxApi)))
  const [hosts, setHosts] = useState<SandboxHostView[]>([])
  const found = useRef<{ ids: ReadonlySet<string>; at: number } | null>(null)
  const read = useCallback((): void => {
    if (!api) return
    const known = found.current
    const again = known === null || Date.now() - known.at >= FIND_EVERY_MS
    void readSandboxHosts(api, 'This computer', again ? undefined : known.ids).then(
      (next) => {
        if (again) found.current = { ids: new Set(next.filter((h) => !h.local).map((h) => h.machineId)), at: Date.now() }
        setHosts(next)
      },
      () => setHosts([])
    )
  }, [api])
  useEffect(() => {
    if (!api || (typeof api.sandboxList !== 'function' && typeof api.callMachine !== 'function')) return undefined
    read()
    const timer = setInterval(read, READ_EVERY_MS)
    return () => clearInterval(timer)
  }, [api, read])
  if (!api) return null
  return <SandboxesView hosts={hosts} api={api} onChanged={read} variant={variant} />
}
