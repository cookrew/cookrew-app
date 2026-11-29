import { useCallback, useEffect, useState } from 'react'
import { SANDBOX_TASK_MAX } from '../../../shared/sandbox'
import type { ShareRecordView } from '../../../shared/sandbox-share'
import { useSheetEscape } from '../workspace-sheet'
import { SandboxChangesPanel } from './SandboxChangesPanel'
import { refusalOf, sandboxDevicesOf, SHARE_COPY as COPY, type SandboxDevice, type ShareApi } from './share-client'
import './sandbox-share.css'

/**
 * SHARE INTO SANDBOX…, ON A WORKSPACE OF THE WALL (2026-11-29): the account's
 * sandbox devices, each with Share (or Share again, which asks before it
 * replaces the sandbox's copy) and, once shared from here, Changes, which opens
 * the review (SandboxChangesPanel).
 */

export interface SandboxShareSheetProps {
  readonly api: ShareApi
  readonly workspace: { readonly id: string; readonly name: string }
  readonly onClose: () => void
}

type Devices = { readonly kind: 'loading' } | { readonly kind: 'failed' } | { readonly kind: 'ready'; readonly list: readonly SandboxDevice[] }
interface Said {
  readonly deviceId: string
  readonly text: string
  readonly bad: boolean
}

export function SandboxShareSheet({ api, workspace, onClose }: SandboxShareSheetProps): React.JSX.Element {
  const [devices, setDevices] = useState<Devices>({ kind: 'loading' })
  const [records, setRecords] = useState<readonly ShareRecordView[]>([])
  const [task, setTask] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<Said | null>(null)
  const [asking, setAsking] = useState<string | null>(null)
  const [reviewing, setReviewing] = useState<SandboxDevice | null>(null)
  useSheetEscape(reviewing ? () => undefined : onClose)

  const readRecords = useCallback((): void => {
    api.shareList(workspace.id).then((rows) => setRecords(Array.isArray(rows) ? rows : []), () => setRecords([]))
  }, [api, workspace.id])

  useEffect(() => {
    let live = true
    const machines = api.zoomFleetMachines ? api.zoomFleetMachines() : Promise.reject(new Error('no machines'))
    machines.then(
      (answer) => live && setDevices(answer.ok ? { kind: 'ready', list: sandboxDevicesOf(answer.machines) } : { kind: 'failed' }),
      () => live && setDevices({ kind: 'failed' })
    )
    readRecords()
    return () => {
      live = false
    }
  }, [api, readRecords])

  const share = (device: SandboxDevice, replace: boolean): void => {
    if (busy !== null) return
    setBusy(device.id)
    setSaid(null)
    setAsking(null)
    const options = { ...(task.trim() ? { task: task.trim() } : {}), ...(replace ? { replace: true } : {}) }
    api
      .shareStart(workspace.id, device.id, options)
      .then(
        (answer) => {
          if (answer.ok && 'dir' in answer) {
            setSaid({ deviceId: device.id, text: COPY.shared(answer.dir, answer.files, answer.skipped), bad: false })
            readRecords()
            return
          }
          if ('exists' in answer && answer.exists) setAsking(device.id)
          setSaid({ deviceId: device.id, text: refusalOf(answer), bad: !('exists' in answer && answer.exists) })
        },
        () => setSaid({ deviceId: device.id, text: COPY.failed, bad: true })
      )
      .finally(() => setBusy(null))
  }

  if (reviewing) return <SandboxChangesPanel api={api} workspaceId={workspace.id} device={reviewing} onClose={() => setReviewing(null)} />
  const sharedTo = new Set(records.map((one) => one.deviceId.toLowerCase()))
  return (
    <div className="cr-ws-new cr-share-sheet" role="dialog" aria-label="Share into sandbox">
      <div className="cr-ws-new-head">{COPY.head(workspace.name).toUpperCase()}</div>
      <p className="cr-ws-say quiet">{COPY.lede}</p>
      {devices.kind === 'loading' && <p className="cr-ws-say quiet">{COPY.loading}</p>}
      {devices.kind === 'failed' && <p className="cr-ws-say refused">{COPY.unreadable}</p>}
      {devices.kind === 'ready' && devices.list.length === 0 && <p className="cr-ws-say">{COPY.none}</p>}
      {devices.kind === 'ready' && devices.list.length > 0 && (
        <>
          <input className="cr-ws-input" type="text" value={task} maxLength={SANDBOX_TASK_MAX} placeholder={COPY.task} aria-label={COPY.task} onChange={(e) => setTask(e.target.value)} />
          <ul className="cr-share-devices">
            {devices.list.map((device) => {
              const shared = sharedTo.has(device.id.toLowerCase())
              return (
                <li key={device.id} data-device={device.id}>
                  <span className="cr-share-device">
                    <b>{device.name}</b>
                    {!device.online && <small> · {COPY.offline}</small>}
                  </span>
                  <button type="button" className="cr-ws-cancel" disabled={busy !== null} onClick={() => share(device, asking === device.id)}>
                    {busy === device.id ? COPY.sharing : asking === device.id ? COPY.replace : shared ? COPY.again : COPY.share}
                  </button>
                  {shared && (
                    <button type="button" className="cr-ws-cancel" disabled={busy !== null} onClick={() => setReviewing(device)}>
                      {COPY.changes}
                    </button>
                  )}
                  {said?.deviceId === device.id && (
                    <p className={`cr-ws-say${said.bad ? ' refused' : ''}`} role="status">
                      {said.text}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
      <div className="cr-ws-new-foot">
        <button type="button" className="cr-ws-cancel" autoFocus onClick={onClose}>
          {COPY.close}
        </button>
      </div>
    </div>
  )
}
