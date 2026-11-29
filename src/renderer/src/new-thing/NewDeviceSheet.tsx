import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { FIRST_TASK_MAX } from '../../../shared/cloud-sandboxes'
import { SANDBOX_ORDER_WORDS as COPY } from '../../../shared/cloud-words'
import { offeredProviders } from '../routing/cloud-sandboxes-view'
import { NewSheet } from './NewSheet'
import { deviceSources, type DeviceSourceOptions } from './device-sources'
import type { SandboxPanel } from './sandbox-panel'

export type DeviceChoice = 'cloud' | 'computer' | 'phone' | 'watch'

export function NewDeviceSheet({ options, panel, onClose, onPair }: {
  readonly options: DeviceSourceOptions
  readonly panel: SandboxPanel
  readonly onClose: () => void
  readonly onPair: (choice: Exclude<DeviceChoice, 'cloud'>) => void
}): React.JSX.Element {
  const state = useSyncExternalStore(panel.subscribe, panel.get, panel.get)
  const dialog = useRef<HTMLDialogElement>(null)
  const [choice, setChoice] = useState<string | null>(null)
  const [task, setTask] = useState('')

  useLayoutEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])
  useEffect(() => {
    panel.clearProblem()
    if (options.username) void panel.loadProviders()
  }, [panel, options.username])

  const offers = offeredProviders(state.providers)
  const offer = offers.find((row) => row.online && row.sandboxes && row.sandboxes.free > 0) ?? offers.find((row) => row.online) ?? offers[0]
  const loading = Boolean(options.username) && !state.loadedOffers
  const selected = choice ?? (offer?.online || loading ? 'cloud' : 'computer')
  const sources = deviceSources(options, offer, state.offersProblem, loading)
  const selectedSource = sources.find((source) => source.id === selected)
  const busy = state.busy !== null
  const submit = (): void => {
    if (busy || selectedSource?.refusal) return
    if (selected === 'cloud' && offer) {
      void panel.order(offer.deviceId, task).then((made) => { if (made) onClose() })
    } else if (selected === 'computer' || selected === 'phone' || selected === 'watch') {
      onClose()
      onPair(selected)
    }
  }

  return (
    <dialog ref={dialog} className="cr-new-device-dialog" aria-label="New device" onCancel={(event) => {
      event.preventDefault()
      if (!busy) onClose()
    }}>
      <NewSheet
        title="New device"
        inDialog
        fields={selected === 'cloud' && (
          <input className="cr-ws-input" type="text" value={task} maxLength={FIRST_TASK_MAX} placeholder={COPY.task} aria-label={COPY.task} onChange={(event) => setTask(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') submit() }} />
        )}
        sources={sources}
        selected={selected}
        problem={state.problem}
        busy={busy}
        onSelect={(id) => {
          setChoice(id)
          panel.clearProblem()
        }}
        onCancel={onClose}
        onPrimary={submit}
      />
    </dialog>
  )
}
