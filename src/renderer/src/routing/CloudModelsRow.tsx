import { useCallback, useEffect, useState } from 'react'
import { cookrew, type CookrewApi } from '../api'
import type { ModelUsage } from '../../../shared/cloud'
import { MODELS_WORDS, type CloudAnswer, type CloudModelsStatus } from '../../../shared/cloud-words'
import { cloudModelsLines } from './cloud-models-view'
import './devices-guide.css'

/**
 * COOKREW CLOUD MODELS ON THIS DEVICE (main/cloud/models.ts): an option, never
 * on by itself. Off: one button. On: the models offered, today's use, Turn off.
 * Drawn in the Routing panel, and in one line where the first run asks how to
 * get a model (first-run/AccountWays.tsx). Every sentence is text.
 */

type Busy = 'on' | 'off' | null
type ModelsApi = Pick<CookrewApi, 'cloudModelsStatus' | 'cloudModelsEnable' | 'cloudModelsDisable' | 'cloudModelsUsage'>

const NOT_HERE = 'This window cannot change Cookrew Cloud.'

export interface CloudModelsRowViewProps {
  readonly status: CloudModelsStatus
  readonly usage: CloudAnswer<ModelUsage> | null
  readonly busy: Busy
  readonly problem: string | null
  readonly compact?: boolean
  onEnable(): void
  onDisable(): void
}

export function CloudModelsRowView({ status, usage, busy, problem, compact = false, onEnable, onDisable }: CloudModelsRowViewProps): React.JSX.Element {
  const lines = status.on ? cloudModelsLines(status, usage) : null
  const action = status.on ? (
    <button type="button" className="cr-routing-btn" data-item="cloud-models-off" disabled={busy !== null} onClick={onDisable}>
      {busy === 'off' ? MODELS_WORDS.turningOff : MODELS_WORDS.turnOff}
    </button>
  ) : (
    <button type="button" className={compact ? 'fr-fix' : 'cr-routing-btn primary'} data-item="cloud-models-on" disabled={busy !== null} onClick={onEnable}>
      {busy === 'on' ? MODELS_WORDS.turningOn : MODELS_WORDS.offer}
    </button>
  )
  const said = [lines?.refusal ?? null, problem].filter((one): one is string => one !== null)
  const body = (
    <>
      {lines && (
        <span>
          <b>{MODELS_WORDS.on}</b> {lines.models && <small>{lines.models}</small>} {lines.today && <small>{lines.today}</small>}
        </span>
      )}
      {action}
      {said.map((line) => (
        <small key={line} className="cr-routing-bad" role="alert">
          {line}
        </small>
      ))}
    </>
  )
  if (compact) return <span className="cr-cloud-models" data-on={status.on}>{body}</span>
  return (
    <section className="cr-devices cr-cloud-models" aria-label={MODELS_WORDS.head} data-on={status.on}>
      <div className="cr-routing-seg">{MODELS_WORDS.head}</div>
      <div className="cr-devices-use">{body}</div>
    </section>
  )
}

const plain = <T,>(answer: CloudAnswer<T> | { ok: false; reason: string } | undefined): CloudAnswer<T> =>
  answer === undefined ? { ok: false, why: NOT_HERE } : 'reason' in answer && !answer.ok ? { ok: false, why: NOT_HERE } : (answer as CloudAnswer<T>)

const statusOf = (raw: CloudModelsStatus | { ok: false; reason: string } | undefined): CloudModelsStatus | null =>
  raw !== undefined && 'on' in raw ? raw : null

/** Bound to the bridge; absent where it has no Cookrew Cloud (the phone, an older desktop, a server render). */
export function CloudModelsRow({ compact = false }: { compact?: boolean }): React.JSX.Element | null {
  // Read after mount, never during a render: the row also renders where no bridge exists.
  const [api, setApi] = useState<ModelsApi | null>(null)
  const [status, setStatus] = useState<CloudModelsStatus | null>(null)
  const [usage, setUsage] = useState<CloudAnswer<ModelUsage> | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    const bridge = cookrew()
    if (typeof bridge.cloudModelsStatus === 'function') setApi(bridge)
  }, [])
  const read = useCallback(async (from: ModelsApi): Promise<void> => {
    const now = statusOf(await from.cloudModelsStatus?.().catch(() => undefined))
    setStatus(now)
    setUsage(now?.on && from.cloudModelsUsage ? plain(await from.cloudModelsUsage().catch(() => undefined)) : null)
  }, [])
  useEffect(() => {
    if (api !== null) void read(api)
  }, [api, read])
  if (api === null || status === null) return null
  const act = async (which: 'on' | 'off'): Promise<void> => {
    setBusy(which)
    setProblem(null)
    const answer = plain(await (which === 'on' ? api.cloudModelsEnable?.() : api.cloudModelsDisable?.())?.catch(() => undefined))
    setBusy(null)
    if (!answer.ok) setProblem(answer.why)
    await read(api)
  }
  return <CloudModelsRowView compact={compact} status={status} usage={usage} busy={busy} problem={problem} onEnable={() => void act('on')} onDisable={() => void act('off')} />
}
