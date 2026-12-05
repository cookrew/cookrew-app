import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CrIcon } from '../icons'
import { isBoardKey } from '../BoardSearch'
import { InkAvatar } from '../zoom/InkAvatar'
import { FOLD_LIGHTS, FOLD_LIGHT_NAMES, setFoldLight, useFoldLight } from '../zoom/fold-light'
import { canFullscreen, installedFullscreen, pageMedia, toggleFullscreen, useFullscreen } from '../fullscreen'
import { schemeIsDark, setTheme, useTheme } from '../color-scheme'
import { skinInfo } from '../../../shared/skins'
import type { ConsoleMachine } from './console-devices'
import {
  boardEntries,
  foundWords,
  kindCountsOf,
  matchRows,
  pickRow,
  rowsOfKind,
  ROW_KINDS,
  searchRowsOf,
  stepActive,
  waitingOf,
  workingOf,
  KIND_WORDS,
  type BoardKind,
  type SearchRow
} from './console-search'
// THE DESKTOP'S BOARD IS DRAWN WITH THE DESKTOP'S OWN SHEETS: its panel, its rows, its chips
// (agent-roster.css · RosterPanel/AgentRow; team-fork.css · tf-panel/tf-head). Loaded with this
// chunk, not the console's first load.
import '../team-fork.css'
import '../agent-roster.css'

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

export interface ConsoleSearchProps {
  readonly machines: readonly ConsoleMachine[]
  /** Into a machine at the row's own place: a workspace's crew with the agent named, or an artifact's full view. */
  readonly onEnter: (machine: string, workspace: string, side: 'agents' | 'items', agent?: string | null, item?: string | null) => void
}

export function ConsoleSearch({ machines, onEnter }: ConsoleSearchProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<BoardKind>('all')
  const [active, setActive] = useState(-1)
  const [top, setTop] = useState<number | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const rows = useMemo(() => searchRowsOf(machines), [machines])
  const found = useMemo(() => matchRows(rows, query), [rows, query])
  const searching = query.trim() !== ''
  // The rows the keys walk: all of them, or the one kind the chips chose.
  const shown = useMemo(() => rowsOfKind(found, kind), [found, kind])
  const waiting = waitingOf(rows)

  const close = useCallback((): void => {
    setOpen(false)
    setQuery('')
    setKind('all')
    setActive(-1)
    input.current?.blur()
  }, [])
  const pick = (row: SearchRow): void => {
    close()
    pickRow(row, { enter: onEnter })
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

  // A new query starts the list at its top, every kind showing again.
  useEffect(() => {
    setKind('all')
    setActive(query.trim() ? 0 : -1)
  }, [query])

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
    if (active >= 0) pop.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' })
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
            <SearchList rows={found} searching={searching} kind={kind} active={active} query={query} onKind={setKind} onActive={setActive} onPick={pick} />
          </div>,
          document.body
        )}
    </div>
  )
}

/** The phase a face and its rail say (AgentRow.tsx · PHASE_LABEL), from the status the summary gave. */
const PHASE: Record<string, { phase: string; label: string }> = {
  waiting: { phase: 'waiting', label: 'NEEDS YOU' },
  working: { phase: 'working', label: 'WORKING' },
  failed: { phase: 'failed', label: 'FAILED' },
  done: { phase: 'done', label: 'DONE' },
  idle: { phase: 'quiet', label: 'QUIET' },
  offline: { phase: 'offline', label: 'OFFLINE' }
}

/** One agent of any machine's crew, as the desktop's AgentRow draws it: rail by phase, face, chips and its latest line. */
function AgentResult({ row, active, onPick }: { readonly row: Extract<SearchRow, { kind: 'agent' }>; readonly active: boolean; readonly onPick: () => void }): React.JSX.Element {
  const phase = PHASE[row.status] ?? PHASE.idle
  return (
    <div className={`ags-row${active ? ' selected' : ''}`} data-phase={phase.phase} data-active={active || undefined} role="option" aria-selected={active} tabIndex={-1} title={row.name} onMouseDown={(e) => e.preventDefault()} onClick={onPick}>
      <span className="ags-avatar">
        <span className={`vi-avatar ${row.status}`}>
          <InkAvatar id={row.agent} preset={row.preset} orch={row.orch} status={row.status} weight="small" />
        </span>
      </span>
      <span className="ags-body">
        <span className="ags-nameline">
          <span className="ags-name">{row.name}</span>
          <span className="cr-chip">{row.preset}</span>
          {row.orch && <span className="cr-chip amber">ORCH</span>}
          <span className="cr-chip violet">{row.workspaceName}</span>
          <span className="cr-chip" title={row.machineName}>
            {row.machineName}
          </span>
        </span>
        {(row.line || row.word) && (
          <span className="ags-turn">
            {row.line && <span className="ags-latest-text">{row.line}</span>}
            <span className="ags-meta">
              <span className="ags-phase">{phase.label}</span>
            </span>
          </span>
        )}
      </span>
    </div>
  )
}

/** A browser or a note of any machine's workspace, as NoteRow/BrowserRow draw one: the tile, the kind chip, where it is. */
function ElementResult({ row, active, onPick }: { readonly row: Extract<SearchRow, { kind: 'browser' | 'note' }>; readonly active: boolean; readonly onPick: () => void }): React.JSX.Element {
  const kind = row.kind === 'browser' ? 'BROWSER' : 'NOTE'
  return (
    <div className={`ags-row ags-element${active ? ' selected' : ''}`} data-active={active || undefined} role="option" aria-selected={active} tabIndex={-1} title={row.name} onMouseDown={(e) => e.preventDefault()} onClick={onPick}>
      <span className={`ags-avatar ags-el-tile ${row.kind}`}>
        <CrIcon name={row.kind} />
      </span>
      <span className="ags-body">
        <span className="ags-nameline">
          <span className="ags-name">{row.name}</span>
          <span className="cr-chip">{kind}</span>
          <span className="cr-chip violet">{row.workspaceName}</span>
          <span className="cr-chip" title={row.machineName}>
            {row.machineName}
          </span>
        </span>
        {row.line && <span className="ags-line">{row.line}</span>}
      </span>
    </div>
  )
}

/**
 * THE DROP: the desktop's BOARD panel (RosterPanel.tsx, variant popover), over
 * every machine the console can read. A search groups what it found by kind —
 * agents, browsers, notes — each kind's first few under its head and an "all N"
 * under them, with the kind chips above; at rest it is the plain board. The
 * row the keys stand on is lit; a press opens that row's own place.
 */
export function SearchList({ rows, searching = false, kind = 'all', active = -1, query = '', onKind = () => undefined, onActive = () => undefined, onPick }: {
  /** Every row that matched, every kind. */
  readonly rows: readonly SearchRow[]
  /** A query is up: the count reads what was found, and the kind chips show. */
  readonly searching?: boolean
  readonly kind?: BoardKind
  /** The row the keys stand on: its place in rowsOfKind(rows, kind). */
  readonly active?: number
  readonly query?: string
  readonly onKind?: (kind: BoardKind) => void
  readonly onActive?: (at: number) => void
  readonly onPick: (row: SearchRow) => void
}): React.JSX.Element {
  const counts = kindCountsOf(rows)
  // At rest the plain board: every row, no heads and no "all N" (the desktop's panel at rest).
  const entries: ReturnType<typeof boardEntries> = searching ? boardEntries(rows, kind) : rowsOfKind(rows, kind).map((row, at) => ({ kind: 'row', row, at }))
  const agents = rows.filter((row) => row.kind === 'agent')
  // At rest the count is who has run, as the desktop's panel says it: resting and offline agents are not "active".
  const live = agents.filter((row) => row.kind === 'agent' && row.status !== 'idle' && row.status !== 'offline').length
  const count = searching ? foundWords(counts) : `${live} active · ${agents.length} total`
  const chips = searching && rows.length > 0
  const row = (entry: Extract<ReturnType<typeof boardEntries>[number], { kind: 'row' }>): React.JSX.Element =>
    entry.row.kind === 'agent' ? (
      <AgentResult key={entry.row.key} row={entry.row} active={entry.at === active} onPick={() => onPick(entry.row)} />
    ) : (
      <ElementResult key={entry.row.key} row={entry.row} active={entry.at === active} onPick={() => onPick(entry.row)} />
    )
  return (
    <div className="tf-panel roster-panel popover">
      <div className="tf-head">
        <CrIcon name="agent" />
        <span className="tf-title">BOARD</span>
        <span className="roster-count">{count}</span>
      </div>
      {chips && (
        <div className="roster-kinds" role="tablist" aria-label="Show">
          {(['all', ...ROW_KINDS] as const)
            .filter((one) => one === 'all' || counts[one] > 0)
            .map((one) => (
              <button
                key={one}
                type="button"
                role="tab"
                aria-selected={kind === one}
                className={`roster-kind${kind === one ? ' on' : ''}`}
                onClick={() => {
                  onKind(one)
                  onActive(-1)
                }}
              >
                {one === 'all' ? 'All' : KIND_WORDS[one].many}
                <span className="roster-kind-count">{one === 'all' ? rows.length : counts[one]}</span>
              </button>
            ))}
        </div>
      )}
      <div className="roster-list" id="cd-find-list" role="listbox" aria-label="Found">
        {rows.length === 0 ? (
          <div className="tf-role-note">{searching ? `Nothing matches “${query.trim()}”.` : 'No agents yet.'}</div>
        ) : (
          entries.map((entry) =>
            entry.kind === 'row' ? (
              row(entry)
            ) : entry.kind === 'head' ? (
              <div key={`head-${entry.of}`} className="roster-kind-head">
                <span>{KIND_WORDS[entry.of].many}</span>
                <span className="roster-kind-count">{entry.count}</span>
              </div>
            ) : (
              <button key={`more-${entry.of}`} type="button" className="roster-kind-more" onClick={() => onKind(entry.of)}>
                All {entry.count} {KIND_WORDS[entry.of].many} →
              </button>
            )
          )
        )}
      </div>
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

