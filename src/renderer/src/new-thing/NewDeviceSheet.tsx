import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { cookrew } from '../api'
import { FIRST_TASK_MAX } from '../../../shared/cloud-sandboxes'
import { SANDBOX_ORDER_WORDS as COPY } from '../../../shared/cloud-words'
import { offeredProviders } from '../routing/cloud-sandboxes-view'
import { NewSheet } from './NewSheet'
import { deviceSources, type DeviceSourceOptions } from './device-sources'
import type { SandboxPanel } from './sandbox-panel'
import { mintPairCode, PAIR_COPY, type PairKind } from './pair-code'

// Drawn once a code is shown, on the desktop only: the console's first load never carries it.
const PairCodePane = lazy(() => import('./PairCodePane').then((module) => ({ default: module.PairCodePane })))

type Pairing = { readonly kind: PairKind; readonly code: string; readonly expiresAt: number; readonly seen: number }

export type DeviceChoice = 'cloud' | 'computer' | 'phone' | 'watch'

export function NewDeviceSheet({ options, panel, initial, onClose, onPair }: {
  readonly options: DeviceSourceOptions
  /** The tile it opens on; absent, the cloud sandbox when one is offered. */
  readonly initial?: DeviceChoice
  readonly panel: SandboxPanel
  readonly onClose: () => void
  readonly onPair: (choice: Exclude<DeviceChoice, 'cloud'>) => void
}): React.JSX.Element {
  const state = useSyncExternalStore(panel.subscribe, panel.get, panel.get)
  const dialog = useRef<HTMLDialogElement>(null)
  const [choice, setChoice] = useState<string | null>(initial ?? null)
  const [task, setTask] = useState('')
  // A computer, a phone and a watch: one code, shown in this dialog (pair-code.ts). Desktop only.
  const pairsHere = options.surface === 'desktop' && Boolean(options.username)
  const [password, setPassword] = useState('')
  const [needsPassword, setNeedsPassword] = useState(true)
  const [pairing, setPairing] = useState<Pairing | null>(null)
  const [minting, setMinting] = useState(false)
  const [pairProblem, setPairProblem] = useState<string | null>(null)
  useEffect(() => {
    if (!pairsHere) return
    // A passwordless account is stepped up by its provider instead: no field to type in.
    void cookrew()
      .watchState?.()
      .then((watch) => setNeedsPassword(watch.account !== 'passwordless'))
      .catch(() => undefined)
  }, [pairsHere])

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
  const busy = state.busy !== null || minting
  const isPairKind = (id: string): id is PairKind => id === 'computer' || id === 'phone' || id === 'watch'
  const mint = (kind: PairKind): void => {
    if (needsPassword && password.length === 0) return setPairProblem('Type your account password first.')
    setMinting(true)
    setPairProblem(null)
    void mintPairCode(cookrew(), kind, password)
      .then((minted) => {
        setPassword('')
        if (minted.ok) setPairing({ kind, code: minted.code, expiresAt: minted.expiresAt, seen: minted.seen })
        else setPairProblem(minted.message)
      })
      .finally(() => setMinting(false))
  }
  const submit = (): void => {
    if (busy || selectedSource?.refusal) return
    if (selected === 'cloud' && offer) {
      void panel.order(offer.deviceId, task).then((made) => { if (made) onClose() })
    } else if (isPairKind(selected) && pairsHere) {
      mint(selected)
    } else if (isPairKind(selected)) {
      onClose()
      onPair(selected)
    }
  }

  return (
    <dialog ref={dialog} className="cr-new-device-dialog" aria-label="New device" onCancel={(event) => {
      event.preventDefault()
      if (!busy) onClose()
    }}>
      {pairing !== null ? (
        <Suspense fallback={null}>
          <PairCodePane
            kind={pairing.kind}
            code={pairing.code}
            expiresAt={pairing.expiresAt}
            seen={pairing.seen}
            onAgain={() => setPairing(null)}
            onClose={onClose}
          />
        </Suspense>
      ) : (
        <NewSheet
          title="New device"
          inDialog
          fields={
            selected === 'cloud' ? (
              <input className="cr-ws-input" type="text" value={task} maxLength={FIRST_TASK_MAX} placeholder={COPY.task} aria-label={COPY.task} onChange={(event) => setTask(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') submit() }} />
            ) : isPairKind(selected) && pairsHere && needsPassword ? (
              <input className="cr-ws-input" type="password" autoComplete="current-password" value={password} placeholder={PAIR_COPY.PASSWORD} aria-label={PAIR_COPY.PASSWORD} onChange={(event) => setPassword(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') submit() }} />
            ) : undefined
          }
          sources={sources}
          selected={selected}
          problem={state.problem ?? pairProblem}
          busy={busy}
          onSelect={(id) => {
            setChoice(id)
            setPairProblem(null)
            panel.clearProblem()
          }}
          onCancel={onClose}
          onPrimary={submit}
        />
      )}
    </dialog>
  )
}
