import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { cookrew } from '../api'
import { SETTINGS_SHEET_PARTITION, magpiePagePort } from '../../../shared/magpie-sheet'
import { openMagpieCard } from './magpie-card'
import { magpieSheet } from './magpie-sheet-store'

/**
 * MAGPIE'S SETTINGS, IN THE APP (owner 2026-11-29: built in, not a card on the
 * canvas). Magpie's own page (accounts, keys, routing groups, a Remote magpie
 * provider, sharing with other computers) in a sheet over the stage, in a
 * webview of its own session (shared/magpie-sheet.ts). Main signs the session
 * in and answers with the bare address; the key never reaches this window.
 * "Open as a card" puts the same page on the canvas, as before.
 */

/** Electron's <webview>, as much of it as this needs. */
type MagpieView = HTMLElement & { reload: () => void }

export type MagpieSheetPage = { state: 'asking' } | { state: 'open'; url: string } | { state: 'failed'; why: string }

/** Chromium's "the load was replaced by another": not a failure of the page. */
const ABORTED = -3

export const SHEET_COPY = {
  TITLE: 'Magpie',
  SUB: 'accounts · keys · routing groups · Magpie remote',
  ASKING: 'Starting Magpie’s page…',
  NOT_LOADED: 'Magpie’s page did not load.',
  RETRY: 'Try again',
  RELOAD: 'Reload',
  AS_CARD: 'Open as a card',
  NO_DESKTOP: 'Magpie’s settings open from the desktop app.'
} as const

/** The sheet, drawn for a page state: pure of main, so it renders in tests. */
export function MagpieSheetView({
  page,
  onClose,
  onRetry,
  onAsCard,
  viewRef
}: {
  page: MagpieSheetPage
  onClose: () => void
  onRetry: () => void
  onAsCard: () => void
  viewRef?: (el: MagpieView | null) => void
}): React.JSX.Element {
  const view = useRef<MagpieView | null>(null)
  // One callback for the element's life: a new one each render would detach and attach it again.
  const attach = useCallback(
    (el: unknown) => {
      view.current = el as MagpieView | null
      viewRef?.(view.current)
    },
    [viewRef]
  )
  return (
    <div className="gs-scrim cr-magpie-sheet" role="dialog" aria-modal="true" aria-label={SHEET_COPY.TITLE} onClick={onClose}>
      <div className="cr-magpie-panel" data-state={page.state} onClick={(e) => e.stopPropagation()}>
        <header className="cr-magpie-head">
          <b>{SHEET_COPY.TITLE}</b>
          <span className="cr-magpie-sub">{SHEET_COPY.SUB}</span>
          <span className="cr-magpie-sp" />
          <button type="button" className="cr-routing-btn" disabled={page.state !== 'open'} onClick={() => view.current?.reload()}>
            {SHEET_COPY.RELOAD}
          </button>
          <button type="button" className="cr-routing-btn" onClick={onAsCard}>
            {SHEET_COPY.AS_CARD}
          </button>
          <button type="button" className="cr-routing-btn" onClick={onClose} aria-label="Close" autoFocus>
            ✕
          </button>
        </header>
        {page.state === 'asking' && (
          <p className="cr-magpie-note" role="status">
            {SHEET_COPY.ASKING}
          </p>
        )}
        {page.state === 'failed' && (
          <p className="cr-magpie-note cr-routing-bad" role="alert">
            {page.why}{' '}
            <button type="button" className="cr-routing-btn" onClick={onRetry}>
              {SHEET_COPY.RETRY}
            </button>
          </p>
        )}
        {page.state === 'open' && (
          <webview
            ref={attach}
            className="cr-magpie-view"
            partition={SETTINGS_SHEET_PARTITION}
            src={page.url}
          />
        )}
      </div>
    </div>
  )
}

/** The sheet with main behind it: asks for the page on each opening, and says when it fails. */
export function MagpieSheet({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [page, setPage] = useState<MagpieSheetPage>({ state: 'asking' })
  const [ask, setAsk] = useState(0)
  const [view, setView] = useState<MagpieView | null>(null)

  useEffect(() => {
    let live = true
    setPage({ state: 'asking' })
    const open = cookrew().magpieSheetOpen
    if (typeof open !== 'function') {
      setPage({ state: 'failed', why: SHEET_COPY.NO_DESKTOP })
      return undefined
    }
    open()
      .then((answer) => {
        if (!live) return
        if (!answer.ok) setPage({ state: 'failed', why: answer.why })
        // Only the bare loopback page main hands out: anything else is not Magpie's.
        else if (magpiePagePort(answer.url) === null) setPage({ state: 'failed', why: SHEET_COPY.NOT_LOADED })
        else setPage({ state: 'open', url: answer.url })
      })
      .catch(() => live && setPage({ state: 'failed', why: SHEET_COPY.NOT_LOADED }))
    return () => {
      live = false
    }
  }, [ask])

  // The page failing to load says so, with a way to ask main again (it restarts Magpie's page).
  useEffect(() => {
    if (view === null) return undefined
    const onFailed = (event: Event): void => {
      const { errorCode, isMainFrame } = event as Event & { errorCode?: number; isMainFrame?: boolean }
      if (isMainFrame === false || errorCode === ABORTED) return
      setPage({ state: 'failed', why: SHEET_COPY.NOT_LOADED })
    }
    const onGone = (): void => setPage({ state: 'failed', why: SHEET_COPY.NOT_LOADED })
    view.addEventListener('did-fail-load', onFailed)
    view.addEventListener('render-process-gone', onGone)
    return () => {
      view.removeEventListener('did-fail-load', onFailed)
      view.removeEventListener('render-process-gone', onGone)
    }
  }, [view])

  // Esc closes it while the keys are this window's (inside the page they are Magpie's).
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return (
    <MagpieSheetView
      page={page}
      onClose={onClose}
      onRetry={() => setAsk((n) => n + 1)}
      onAsCard={() => {
        onClose()
        void openMagpieCard()
      }}
      viewRef={setView}
    />
  )
}

/** Drawn once in the app: the sheet while it is open, nothing otherwise. */
export function MagpieSheetHost(): React.JSX.Element | null {
  const open = useSyncExternalStore(magpieSheet.subscribe, magpieSheet.get, magpieSheet.get)
  useEffect(() => magpieSheet.host(), [])
  return open ? <MagpieSheet onClose={magpieSheet.hide} /> : null
}
