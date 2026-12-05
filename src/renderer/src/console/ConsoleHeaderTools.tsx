import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CrIcon } from '../icons'
import { isBoardKey } from '../BoardSearch'
import { askCanvasPick } from '../zoom/agent-keys'
import { FOLD_LIGHTS, FOLD_LIGHT_NAMES, setFoldLight, useFoldLight } from '../zoom/fold-light'
import { canFullscreen, installedFullscreen, pageMedia, toggleFullscreen, useFullscreen } from '../fullscreen'
import { schemeIsDark, setTheme, useTheme } from '../color-scheme'
import { skinInfo } from '../../../shared/skins'
import type { ConsoleMachine } from './console-devices'
import { matchRows, pickRow, searchRowsOf, SEARCH_SHOWN, stepActive, waitingOf, workingOf, type SearchRow } from './console-search'

/**
 * THE CONSOLE'S BAR, ITS RIGHT SIDE, AS THE DESKTOP'S (owner 2026-12-05: the
 * console's Devices level works as the desktop's): the search box with its `/`
 * (BoardSearch.tsx) and the ⋯ menu (HeaderMore.tsx, native/app/more_menu.go),
 * either side of the account's avatar as the desktop has them. Its own chunk:
 * the first load carries none of it (tests/console-first-load.test.ts).
 */

// The skin sheet is the desktop's own: fetched when it is asked for.
const SkinSheetView = lazy(() => import('../skins/SkinSheet').then((m) => ({ default: m.SkinSheetView })))

/** The drop hangs this far under the bar's bottom edge (BoardSearch.tsx · DROP_PX). */
const DROP_PX = 6

const placeOf = (row: SearchRow): string => `${row.workspaceName} · ${row.machineName}`

export interface ConsoleSearchProps {
  readonly machines: readonly ConsoleMachine[]
  readonly onEnter: (machine: string, workspace: string, side: 'agents' | 'items', agent?: string | null) => void
}

export function ConsoleSearch({ machines, onEnter }: ConsoleSearchProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(-1)
  const [top, setTop] = useState<number | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const rows = useMemo(() => searchRowsOf(machines), [machines])
  const found = useMemo(() => matchRows(rows, query), [rows, query])
  const shown = found.slice(0, SEARCH_SHOWN)
  const waiting = waitingOf(rows)

  const close = useCallback((): void => {
    setOpen(false)
    setQuery('')
    setActive(-1)
    input.current?.blur()
  }, [])
  const pick = (row: SearchRow): void => {
    close()
    pickRow(row, { askPick: askCanvasPick, enter: onEnter })
  }

  // `/` from anywhere that is not a text field (BoardSearch.tsx · isBoardKey).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!isBoardKey(e, e.target)) return
      e.preventDefault()
      setOpen(true)
      input.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // A new query starts the list at its top.
  useEffect(() => setActive(query.trim() ? 0 : -1), [query])

  useLayoutEffect(() => {
    if (!open) return undefined
    const place = (): void => {
      const bar = root.current?.closest('.cr-header') ?? root.current
      if (bar) setTop(Math.round(bar.getBoundingClientRect().bottom) + DROP_PX)
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    // Capture: the canvas swallows a press before it bubbles.
    const onPointer = (e: PointerEvent): void => {
      const target = e.target as Node
      if (!root.current?.contains(target) && !pop.current?.contains(target)) close()
    }
    // Esc clears a query first, then folds the list, and is not the canvas's.
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      if (query && document.activeElement === input.current) setQuery('')
      else close()
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open, query, close])

  // The row the keys stand on stays in sight.
  useEffect(() => {
    if (active >= 0) pop.current?.querySelector(`[data-row="${active}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      setActive((at) => stepActive(at, shown.length, e.key === 'ArrowDown' ? 1 : -1))
    } else if (e.key === 'Enter') {
      const row = shown[active >= 0 ? active : 0]
      if (row) {
        e.preventDefault()
        pick(row)
      }
    }
  }

  return (
    <div className={`cr-board-search${open ? ' open' : ''}`} ref={root}>
      <label className="cr-board-box" title="Search every machine ( / )">
        <CrIcon name="search" />
        <input
          ref={input}
          className="cr-board-input"
          type="search"
          value={query}
          placeholder="Search agents, browsers, notes…"
          aria-label="Search every machine"
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? 'cd-find-list' : undefined}
          aria-activedescendant={open && active >= 0 ? `cd-find-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value)
            setOpen(true)
          }}
          onKeyDown={onKeyDown}
        />
        {!open && waiting > 0 && (
          <span className="cr-board-badge" title={`${waiting} waiting on you`}>
            {waiting}
          </span>
        )}
        {!open && <kbd className="cr-board-kbd">/</kbd>}
        {open && (
          <button
            type="button"
            className="cr-board-clear"
            aria-label={query ? 'Clear' : 'Close the search'}
            title={query ? 'Clear' : 'Close'}
            onClick={() => {
              if (query) {
                setQuery('')
                input.current?.focus()
              } else close()
            }}
          >
            <CrIcon name="close" />
          </button>
        )}
      </label>
      {open &&
        top !== null &&
        createPortal(
          <div className="cr-board-pop" ref={pop} style={{ top }}>
            <SearchList rows={shown} total={found.length} empty={rows.length === 0} active={active} onActive={setActive} onPick={pick} />
          </div>,
          document.body
        )}
    </div>
  )
}

/** The drop: a row per agent, browser or note, the one the keys stand on lit. */
export function SearchList({ rows, total, empty, active, onActive, onPick }: {
  readonly rows: readonly SearchRow[]
  readonly total: number
  /** No machine can be read: there is nothing to look through yet. */
  readonly empty: boolean
  readonly active: number
  readonly onActive: (at: number) => void
  readonly onPick: (row: SearchRow) => void
}): React.JSX.Element {
  if (rows.length === 0) {
    return (
      <div className="cd-find">
        <p className="cd-find-none">{empty ? 'No machine can be read yet.' : 'Nothing matches.'}</p>
      </div>
    )
  }
  return (
    <div className="cd-find">
      <ul className="cd-find-list" id="cd-find-list" role="listbox" aria-label="Found">
        {rows.map((row, i) => (
          <li
            key={row.key}
            id={`cd-find-${i}`}
            data-row={i}
            role="option"
            aria-selected={i === active}
            className="cd-find-row"
            data-kind={row.kind}
            data-status={row.kind === 'agent' ? row.status : undefined}
            // Down, not click: the box would lose focus first and the list fold under the press.
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => onActive(i)}
            onClick={() => onPick(row)}
          >
            <span className="cd-find-mark" aria-hidden="true">
              {row.kind === 'agent' ? <span className="cd-find-dot" /> : <CrIcon name={row.kind} />}
            </span>
            <span className="cd-find-name">{row.name}</span>
            <span className="cd-find-where">{row.kind === 'agent' ? `${row.word} · ${placeOf(row)}` : placeOf(row)}</span>
            {row.line && <span className="cd-find-line">{row.line}</span>}
          </li>
        ))}
      </ul>
      {total > rows.length && <p className="cd-find-more">{total - rows.length} more: type to narrow.</p>}
    </div>
  )
}

export interface ConsoleMoreProps {
  readonly machines: readonly ConsoleMachine[]
  readonly accountHref: string
  /** Read the account's machines again (console-devices.ts · refresh). */
  readonly onRefresh: () => void
}

/**
 * THE ⋯ MENU, AS THE DESKTOP'S (HeaderMore.tsx): what works from a page with
 * no machine entered. How many agents work, Account & security, the skin (this
 * browser's: there is no machine here to keep the account's), the agent light,
 * full screen on a phone's browser, Refresh. The rest of the desktop's rows
 * are a machine's (Activity, Workspaces, Routing, launch settings…): they are
 * there once a machine is entered, in its own bar.
 */
export function ConsoleMore({ machines, accountHref, onRefresh }: ConsoleMoreProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [skins, setSkins] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  const theme = useTheme()
  const light = useFoldLight()
  const fullscreen = useFullscreen()
  const offerFullscreen = typeof document !== 'undefined' && canFullscreen(document) && !installedFullscreen(document, pageMedia)
  const count = useMemo(() => workingOf(searchRowsOf(machines)), [machines])

  useEffect(() => {
    if (!open) return undefined
    const onPointer = (e: PointerEvent): void => {
      if (!root.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        // The menu's Esc, not the canvas's.
        e.stopPropagation()
        close()
        return
      }
      if (root.current?.contains(e.target as Node)) e.stopPropagation()
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open, close])

  return (
    <>
      <div className="cr-more" ref={root}>
        <button type="button" className={`cr-more-btn${open ? ' on' : ''}${count.working > 0 ? ' busy' : ''}`} aria-label="More" aria-expanded={open} aria-controls="cd-more-menu" title="More" onClick={() => setOpen((now) => !now)}>
          <CrIcon name="more" />
        </button>
        {open && (
          <MoreMenu
            working={count.working}
            total={count.total}
            accountHref={accountHref}
            skinName={skinInfo(theme).name}
            light={light}
            fullscreen={offerFullscreen ? fullscreen : null}
            onSkin={() => setSkins(true)}
            onLight={() => setFoldLight(FOLD_LIGHTS[(FOLD_LIGHTS.indexOf(light) + 1) % FOLD_LIGHTS.length])}
            onFullscreen={() => void toggleFullscreen(document)}
            onRefresh={onRefresh}
            onClose={close}
          />
        )}
      </div>
      {skins && (
        <Suspense fallback={null}>
          <SkinSheetView current={theme} night={schemeIsDark()} onPick={setTheme} onClose={() => setSkins(false)} />
        </Suspense>
      )}
    </>
  )
}

/** The menu's rows (HeaderMore.tsx's look); a row pressed closes it, except the agent light, a switch to try in turn. */
export function MoreMenu({ working, total, accountHref, skinName, light, fullscreen, onSkin, onLight, onFullscreen, onRefresh, onClose }: {
  readonly working: number
  readonly total: number
  readonly accountHref: string
  readonly skinName: string
  readonly light: (typeof FOLD_LIGHTS)[number]
  /** Whether the page is full screen; null where full screen is not offered. */
  readonly fullscreen: boolean | null
  readonly onSkin: () => void
  readonly onLight: () => void
  readonly onFullscreen: () => void
  readonly onRefresh: () => void
  readonly onClose: () => void
}): React.JSX.Element {
  return (
    <div
      className="cr-more-menu"
      id="cd-more-menu"
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button, a')) onClose()
      }}
    >
      <div className="cr-more-status" role="presentation">
        <span className={`cd-more-coin${working > 0 ? ' on' : ''}`} aria-hidden="true" />
        <span className="cr-kicker">
          {working}/{total} working
        </span>
      </div>
      <a className="cr-more-item" href={accountHref}>
        <CrIcon name="lock" />
        <span className="cr-more-label">Account &amp; security</span>
      </a>
      <button type="button" className="cr-more-item" aria-haspopup="dialog" title="This browser's look" onClick={onSkin}>
        <CrIcon name="skin" />
        <span className="cr-more-label">Skin: {skinName}…</span>
      </button>
      <button
        type="button"
        className={`cr-more-item${light !== 'hover' ? ' on' : ''}`}
        aria-pressed={light !== 'hover'}
        title="How the crew is lit: only the agent under the pointer, every agent its own peak, or one terrain"
        onClick={(e) => {
          e.stopPropagation()
          onLight()
        }}
      >
        <CrIcon name="dot" />
        <span className="cr-more-label">Agent light: {FOLD_LIGHT_NAMES[light]}</span>
      </button>
      {fullscreen !== null && (
        <button type="button" className={`cr-more-item${fullscreen ? ' on' : ''}`} aria-pressed={fullscreen} title="Hide the browser's address bar and the phone's status and navigation bars" onClick={onFullscreen}>
          <CrIcon name="fullscreen" />
          <span className="cr-more-label">{fullscreen ? 'Exit full screen' : 'Full screen'}</span>
        </button>
      )}
      <button type="button" className="cr-more-item" onClick={onRefresh}>
        <CrIcon name="expand" />
        <span className="cr-more-label">Refresh</span>
      </button>
    </div>
  )
}

