import { useCallback, useEffect, useRef, useState } from 'react'
import { parsePhoneViewport } from '../../../shared/phone-screen'
import type { UseSource, UseSourceCard } from '../../../shared/use-sources'
import { cookrew } from '../api'
import { closeSourcePicker, currentSourceAsk, useSourceAsk } from './source-picker-store'
import { autoUnlock, firstTab, type SourceLoad, type SourceTab } from './source-sheet'
import { remoteWhere, useRemoteActs } from './remote-acts'
import { RemoteConfirmView } from './RemotePanel'
import { SourceSheet } from './SourceSheet'
import { unlockReach } from './unlock-reach'
import { modalOpen } from '../modal-open'
import './source-picker.css'

/**
 * THE WINDOW PICKER (desktop and phone): one sheet, asked for through
 * source-picker-store.ts. It reads the list once when it opens and again on
 * ↻, never on a timer: each read is a capture of every window, and on a phone
 * it is every picture over the relay.
 */

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

function OpenPicker({ card, remoteDesktop, onOpened }: { card: string | null; remoteDesktop: boolean; onOpened: (card: UseSourceCard) => void }): React.JSX.Element {
  const [load, setLoad] = useState<SourceLoad>({ status: 'loading' })
  const [tab, setTab] = useState<SourceTab>(remoteDesktop ? 'screens' : 'windows')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const tabChosen = useRef(remoteDesktop)
  const asked = useRef(0)
  const [phoneScreen, setPhoneScreen] = useState(false)
  const placing = useRef(false)

  const read = useCallback(async (): Promise<void> => {
    const mine = (asked.current += 1)
    setLoad({ status: 'loading' })
    setError(null)
    try {
      const list = await cookrew().useSources?.()
      if (mine !== asked.current) return
      if (!list) return setLoad({ status: 'failed', error: 'This client cannot list windows' })
      const supportsPhoneScreen = remoteDesktop && card === null && list.phoneScreen === true
      setPhoneScreen(supportsPhoneScreen)
      if (list.state === 'ready' && !supportsPhoneScreen) setTab((value) => value === 'phone' ? 'windows' : value)
      if (!tabChosen.current) setTab(firstTab(list))
      setLoad({ status: 'ready', list })
    } catch (failure) {
      if (mine === asked.current) setLoad({ status: 'failed', error: messageOf(failure) })
    }
  }, [card, remoteDesktop])

  useEffect(() => {
    void read()
    return () => {
      asked.current += 1
    }
  }, [read])

  useEffect(() => {
    // The dialog holds the focus while it is up, and gives it back when it goes.
    const before = document.activeElement
    document.querySelector<HTMLElement>('.sp-sheet')?.focus()
    return () => {
      if (before instanceof HTMLElement) before.focus()
    }
  }, [])

  useEffect(() => {
    // Capture: another handler swallows Escape before a bubbling listener sees it.
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || modalOpen()) return
      event.stopPropagation()
      if (!placing.current) closeSourcePicker()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const pick = async (source: UseSource): Promise<void> => {
    if (busy) return
    const ask = currentSourceAsk()
    placing.current = tab === 'phone'
    setBusy(true)
    setError(null)
    try {
      const viewport = tab === 'phone' ? parsePhoneViewport({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio }) : null
      if (tab === 'phone' && (!viewport || !phoneScreen)) return setError('This viewport cannot be used for a phone screen. You can still share the window at its current size.')
      const opened = await cookrew().openUseSource?.({ source: source.id, ...(card ? { card } : {}), ...(viewport ? { phoneScreen: viewport } : {}) })
      if (currentSourceAsk() !== ask) return
      if (opened?.ok) {
        closeSourcePicker()
        onOpened(opened.card)
      } else {
        setError(opened?.error ?? 'This client cannot open a window')
      }
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      placing.current = false
      setBusy(false)
    }
  }

  const where = remoteWhere()
  const reach = unlockReach(where)
  const acts = useRemoteActs({ state: load.status === 'ready' ? load.list.remote : null, onCheck: read, onOpened: read })

  // Offer unlock once. Cancel returns to the picker, where the user can retry.
  const unlockOffered = useRef(false)
  useEffect(() => {
    if (unlockOffered.current) return
    const action = autoUnlock(load, remoteDesktop, where, reach)
    if (!action) return
    unlockOffered.current = true
    acts.act(action)
  })

  return (
    <>
    <SourceSheet
      load={load}
      tab={tab}
      replacing={card !== null}
      phoneScreen={phoneScreen || tab === 'phone'}
      busy={busy}
      error={error}
      remoteDesktop={remoteDesktop}
      where={where}
      reach={reach}
      actNote={acts.note}
      actBusy={acts.busy}
      onTab={(next) => {
        tabChosen.current = true
        setTab(next)
      }}
      onPick={(source) => void pick(source)}
      onRefresh={() => void read()}
      onAct={acts.act}
      onClose={() => { if (!placing.current) closeSourcePicker() }}
    />
    {acts.confirm && <div className="sp-confirm"><RemoteConfirmView confirm={acts.confirm} onYes={() => acts.answerConfirm(true)} onNo={() => acts.answerConfirm(false)} /></div>}
    </>
  )
}

export function SourcePicker({ onOpened }: { onOpened: (card: UseSourceCard, made: boolean) => void }): React.JSX.Element | null {
  const ask = useSourceAsk()
  if (!ask) return null
  return <OpenPicker key={ask.card ?? ''} card={ask.card} remoteDesktop={ask.remoteDesktop} onOpened={(card) => onOpened(card, ask.card === null)} />
}
