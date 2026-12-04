import { useEffect, useMemo, useRef, useState } from 'react'
import { cookrew, isRemoteMode } from './api'
import { CrIcon } from './icons'
import { AgentAvatar } from './nodes/AgentAvatar'
import { RoleAvatar } from './nodes/RoleAvatar'
import { hasRegistry, useRoster, type AgentRegistryEntry } from './agent-registry'
import { AgentRow } from './AgentRow'
import { exportStateOf, useGrantRoster } from './grant-state'
import { EXPORT_ERROR, fill } from './grant-copy'
import { NoteRow } from './NoteRow'
import { BrowserRow } from './BrowserRow'
import { buildAgentRows, checkpointWanted, type AgentRow as Row } from './agent-rows'
import { useStreamTails } from './stream/use-stream-tails'
import { advanceClock, type ActivityClock } from './activity-clock'
import { searchAgents } from './agent-search'
import { saysNothingMatches } from './board-actions'
import { itemCorpus, searchItems, type BoardItem, type ItemHit } from './item-search'
import {
  KIND_ORDER,
  KIND_WORDS,
  foundWords,
  kindCounts,
  searchEntries,
  type BoardKind,
  type SearchEntry,
} from './board-sections'
import type { TurnMatch } from '../../shared/turn-search'
import {
  EMPTY_FILTER,
  applyFilter,
  buildFacets,
  defaultFilter,
  eventClock,
  filterActive,
  type AgentFacets,
  type AgentFilter,
  type FacetEvent,
} from './agent-facets'
import { TeamForkPicker } from './TeamForkPicker'
import { TaskLanes } from './TaskLanes'
import { taskLanes } from './task-lanes'
import { useAllTodos } from './todo-store'
import { StrayPanes } from './StrayPanes'
import { useCanvasUi } from './canvas-ui'
import { useActivitiesSnapshot, useThumbsSnapshot } from './activity-thumb-store'
import { recoverEligible, recoverErrorToast, recoverToastFor, type RecoverToast } from './recover'
import { dirLabel } from './workspace-v2'
import { TeamSaveBar } from './TeamSaveBar'
import type { BrowserNodeData, NoteNodeData, WorkspaceState } from '../../shared/model'
import {
  PHONE_BOARD_PAGE_SIZE,
  appendBoardEvent,
  boardEventLimit,
  nextPhoneBoardLimit,
  phoneBoardWindow,
} from './phone-board-window'
import './agent-roster.css'

/** Once-only loud warn when the bridge lacks recoverAgent. */
let warnedNoRecover = false

/** How long the recover result toast lingers before auto-dismissing. */
const RECOVER_TOAST_MS = 5000

/**
 * Global agent roster (note item 2): every teammate across ALL workspaces,
 * grouped by workspace with active/inactive flags — so a switch or reboot
 * never hides the crew. Fed by the registry adapter (real API when present,
 * mock from the active workspace otherwise). Phone-friendly sheet. Fresco
 * owns visual polish; this owns structure + data.
 */
export function RosterPanel({
  workspace,
  activeWorkspaceId = null,
  picked: pickedProp,
  onTogglePick,
  onClipStaged,
  editing: editingProp,
  onEditingChange,
  onClose,
  onOpenGrants,
  query: queryProp,
  onQueryChange,
  variant = 'modal',
  actionCount = 0,
  focus = null,
}: {
  /** Opens WHO CAN CALL — the next step after an agent becomes exportable. */
  onOpenGrants?: () => void
  /** Loaded workspace — what FORK TEAM can act on. Null before it loads. */
  workspace: WorkspaceState | null
  /** Active workspace id — scopes facet tags and what SELECT may pick. */
  activeWorkspaceId?: string | null
  /**
   * The CANVAS clipboard selection, shared: picking on the board IS picking
   * on the canvas, so a copy staged here shows the same tray there. Absent
   * (older callers) → a local set.
   */
  picked?: ReadonlySet<string>
  onTogglePick?: (id: string) => void
  /** COPY/CUT staged from the board — jump to the canvas CLIPBOARD mode. */
  onClipStaged?: () => void
  /**
   * Selection mode, CONTROLLED by App when the dock owns the toggle (view
   * variant): the dock's clipboard button slides in where the canvas tools
   * were and drives this. Absent → local state (modal variant).
   */
  editing?: boolean
  onEditingChange?: (editing: boolean) => void
  onClose: () => void
  /**
   * `modal` floats over the canvas on a scrim and closes on an outside click.
   * `view` fills the stage as one of the two main views, where the header's
   * switch is what leaves it — so there is no scrim to dismiss and no ✕, which
   * would otherwise be a second, differently-shaped way out of the same place.
   * `popover` drops under the header's search box (BoardSearch.tsx), which owns
   * the query, Esc and the outside click, so the panel draws no field of its own.
   */
  variant?: 'modal' | 'view' | 'popover'
  /** Rows the search box itself found above this panel (board-actions.ts). */
  actionCount?: number
  /** An agent the box was asked to show (a line it pushed was pressed): its tasks are marked. */
  focus?: { id: string; seq: number } | null
  /** The search, CONTROLLED by the header's box in the popover. Absent → local. */
  query?: string
  onQueryChange?: (query: string) => void
}): React.JSX.Element {
  const roster = useRoster()
  const { zoomToNode, jumpToNode } = useCanvasUi()
  // The roster needs the whole map (it lists every agent's live status); it is
  // one sidebar component, not 91 cards, so a snapshot subscription is right.
  const activities = useActivitiesSnapshot()
  const thumbs = useThumbsSnapshot()
  const [showQuiet, setShowQuiet] = useState(false)
  // WebKit does not return the Board's eager row allocations to the OS after
  // unmount. A phone therefore mounts one screen plus overscan, then widens the
  // window explicitly; leaving Board drops a bounded subtree instead of the
  // full cross-workspace list's allocation high-water.
  const phoneWindowed = isRemoteMode()
  const [phoneRowLimit, setPhoneRowLimit] = useState(PHONE_BOARD_PAGE_SIZE)
  const eventLimit = boardEventLimit(phoneWindowed)
  const [selected, setSelected] = useState<string | null>(null)
  const [localQuery, setLocalQuery] = useState('')
  const query = queryProp ?? localQuery
  const setQuery = onQueryChange ?? setLocalQuery
  const popover = variant === 'popover'
  /** Edit mode: rows become checkboxes and the footer becomes team actions. */
  const [localEditing, setLocalEditing] = useState(false)
  const editing = editingProp ?? localEditing
  const setEditing = onEditingChange ?? setLocalEditing
  const [localPicked, setLocalPicked] = useState<ReadonlySet<string>>(() => new Set())
  const picked = pickedProp ?? localPicked
  const togglePick =
    onTogglePick ??
    ((id: string): void => {
      setLocalPicked((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    })
  const [forkOpen, setForkOpen] = useState(false)
  const [savingTeam, setSavingTeam] = useState(false)
  // Opens on the loaded workspace, and follows a switch; clearing the chip is
  // the way to the whole crew (agent-facets.ts: defaultFilter).
  const [filter, setFilter] = useState<AgentFilter>(() => defaultFilter(activeWorkspaceId))
  useEffect(() => setFilter(defaultFilter(activeWorkspaceId)), [activeWorkspaceId])
  /**
   * The facet tags only surface while the search field holds focus — the
   * board's default face is the roster, not the filter chrome. Focus is
   * tracked at the panel root (capture phase) so moving from the input to a
   * facet chip keeps them open; blur fires before click, so state alone on
   * the input would unmount the chips mid-click.
   */
  const [searchHot, setSearchHot] = useState(false)
  /**
   * The cookrew event log, joined to agents by entityId. It is the ONLY
   * cross-workspace signal of when an agent was last touched — live turn state
   * covers the loaded workspace alone — so it both ranks and filters.
   */
  const [events, setEvents] = useState<FacetEvent[]>([])
  /** Checkpoint hits from the whole ledger, keyed by agent. */
  const [hits, setHits] = useState<Map<string, TurnMatch>>(() => new Map())
  // One clock for every relative label — 228 rows must not each own a timer.
  const [now, setNow] = useState(() => Date.now())
  // When each agent last DID something, as opposed to when the tracker last
  // re-serialized it. This is what the ranking uses; updatedAt advances four
  // times a second and reordered the list continuously (activity-clock.ts).
  const clock = useRef<ActivityClock>({})
  clock.current = advanceClock(clock.current, activities, Date.now())
  const changedAt = useMemo(
    () => ({ ...eventClock(events), ...clock.current }),
    [events, clock.current],
  )
  // THE SAME SOURCE AS THE CARD. An agent the tracker has nothing on since
  // the restart still has its last turn on file; the canvas card tails it
  // (trace-perf T1) and so does its row here, or the Board says QUIET about
  // a crew the canvas shows mid-sentence.
  const idle = useMemo(() => checkpointWanted(roster, activities), [roster, activities])
  // Read again when an agent's activity says it changed, else once a minute (tail-schedule.ts).
  const checkpoints = useStreamTails(idle, activities)
  // The brief lives on the card (TerminalNodeData.brief), not in the registry.
  const briefs = useMemo(() => {
    const out: Record<string, string> = {}
    for (const n of workspace?.nodes ?? []) if (n.kind === 'terminal' && n.brief) out[n.id] = n.brief
    return out
  }, [workspace])
  const all = useMemo(
    () => buildAgentRows({ roster, activities, checkpoints, now, changedAt, briefs }),
    [roster, activities, checkpoints, now, changedAt, briefs],
  )
  // Facet TAGS speak for the CURRENT workspace only — a wall of every
  // workspace's presets/roles was noise; the list itself stays global.
  const facets = useMemo(() => {
    const rows = [...all.live, ...all.quiet]
    const scoped =
      activeWorkspaceId === null ? rows : rows.filter((r) => r.workspaceId === activeWorkspaceId)
    return buildFacets(scoped)
  }, [all, activeWorkspaceId])
  const { live, quiet } = useMemo(
    () => ({
      live: applyFilter(all.live, filter),
      quiet: applyFilter(all.quiet, filter),
    }),
    [all, filter],
  )
  // Searching looks through the WHOLE crew: a quiet agent you are hunting for
  // by name must not be hidden behind a disclosure.
  const searching = query.trim().length > 0
  const results = useMemo(() => {
    if (!searching) return []
    const rows = [...live, ...quiet]
    const direct = searchAgents(rows, query)
    // An agent whose only match is in its HISTORY still belongs in the results;
    // searchAgents only sees what the row currently displays.
    const seen = new Set(direct.map((r) => r.id))
    const historical = rows.filter((r) => !seen.has(r.id) && hits.has(r.id))
    return [...direct, ...historical]
  }, [searching, live, quiet, query, hits])
  const activeCount = roster.filter((a) => a.active).length
  // THE BOARD BY TASK (task-lanes.ts, owner 2026-12-04): the hanging board
  // lays the same rows out by where each task stands, with the agents' own
  // todo lists folded in. Selecting still picks agents, so it keeps the rows.
  const todos = useAllTodos()
  const byTask = popover && !editing
  const lanes = useMemo(() => {
    if (!byTask) return null
    if (!searching) return taskLanes(live, todos, { now })
    return taskLanes([...live, ...quiet], todos, { query, matched: new Set(results.map((r) => r.id)), now })
  }, [byTask, searching, live, quiet, todos, query, results, now])
  const laneCount = lanes ? lanes.doing.length + lanes.todo.length + lanes.done.length : 0
  // The active workspace's NOTES & BROWSERS join the board in the SAME row
  // family as agents, but each kind binds ITS OWN body from the exact
  // source its canvas card uses: a note's content from the workspace state
  // (what NoteNode renders), a browser's snapshot from the shared `thumbs`
  // record (what BrowserNode shows). Three kinds — never one mechanical
  // template.
  const elements = useMemo(
    () => (workspace ? (workspace.nodes.filter((n) => n.kind !== 'terminal') as BoardItem[]) : []),
    [workspace],
  )
  // Search ranks them by name, page title, site, any tab's address or a
  // note's body (item-search.ts). The corpus is lowercased once per workspace
  // state, and only while a search is up — never per keystroke, never at rest.
  const corpus = useMemo(() => (searching && workspace ? itemCorpus(workspace.nodes) : null), [searching, workspace])
  const itemHits = useMemo(() => (corpus ? searchItems(corpus, query) : []), [corpus, query])
  /** Which kind the results show: ALL is a few of each, a kind is all of it. */
  const [pickedKind, setKind] = useState<BoardKind>('all')
  useEffect(() => {
    if (!searching) setKind('all')
  }, [searching])
  const counts = useMemo(() => kindCounts(results, itemHits), [results, itemHits])
  // A picked kind holds while the query is refined, until it finds none of
  // that kind: then the results show ALL rather than an empty list.
  const kind: BoardKind = pickedKind !== 'all' && counts[pickedKind] === 0 ? 'all' : pickedKind
  const searchList = useRef<HTMLDivElement>(null)
  const pickKind = (next: BoardKind): void => {
    setKind(next)
    searchList.current?.scrollTo({ top: 0 })
  }
  /**
   * The grant roster — ONE read for the whole list, shared by every row, so
   * "who can call this" stays legible at rest without forty IPC round trips.
   */
  const { roster: grants, refresh: refreshGrants } = useGrantRoster(activeWorkspaceId)

  /**
   * The first inch of the author journey: mark an agent exportable, or stop.
   *
   * Exporting to NOBODY is the whole point of the two-level model — it makes
   * the agent appear in the grant matrix to be ticked, and it entitles no one
   * until the owner grants someone. The gate reads the same record and its
   * closed default is unchanged.
   */
  const setExportable = async (nodeId: string, name: string, on: boolean): Promise<void> => {
    const api = cookrew() as unknown as {
      grantExport?: (w: string, n: string, c: string[]) => Promise<{ ok: boolean }>
      grantUnexport?: (w: string, n: string) => Promise<{ ok: boolean }>
    }
    if (!activeWorkspaceId) return
    // In flight, so one press cannot become two. Keyed by node: exporting one
    // agent must not freeze the control on every other row.
    setExportBusy(nodeId)
    setExportError((prior) => ({ ...prior, [nodeId]: null }))
    try {
      const call = on
        ? api.grantExport?.(activeWorkspaceId, nodeId, [])
        : api.grantUnexport?.(activeWorkspaceId, nodeId)
      // A bridge without the method resolves undefined, which used to read as
      // success and silently do nothing — the failure mode that makes a control
      // look broken and invites a second press.
      const result = await call
      if (!result?.ok) throw new Error('refused')
      await refreshGrants()
    } catch {
      const copy = on ? EXPORT_ERROR.on : EXPORT_ERROR.off
      setExportError((prior) => ({ ...prior, [nodeId]: fill(copy.text, { agent: name }) }))
    } finally {
      setExportBusy(null)
    }
  }

  /** Node whose export toggle is in flight, and any per-node failure to show. */
  const [exportBusy, setExportBusy] = useState<string | null>(null)
  const [exportError, setExportError] = useState<Record<string, string | null>>({})

  /** Id of the row whose recover is in flight (disables its button). */
  const [recovering, setRecovering] = useState<string | null>(null)
  /**
   * The row we are travelling to, if its card lives in another workspace. The
   * board STAYS OPEN while this is set: closing on the tap handed the owner
   * the canvas they were already looking at and asked them to believe a
   * switch was happening behind it.
   */
  const [opening, setOpening] = useState<string | null>(null)
  /** Read by the answers coming back, which outlive the tap that asked. */
  const openingRef = useRef<string | null>(null)
  /** Transient recover-result toast (ok / defer / warn / error). */
  const [toast, setToast] = useState<RecoverToast | null>(null)
  // LIVE api only (never mocked): the button renders once the bridge has it —
  // both IPC and the phone remote expose recoverAgent (api/remote parity).
  const canRecover = typeof cookrew().recoverAgent === 'function'
  if (!canRecover && !warnedNoRecover) {
    // Loud-absent-bridge rule: a missing op degrades visibly in the console,
    // never silently (the listTraceIndex lesson).
    warnedNoRecover = true
    console.error('[roster] recoverAgent missing on this bridge — RECOVER hidden (older build?)')
  }

  useEffect(() => {
    // The popover's Esc belongs to its search box, which clears before it closes.
    if (popover) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [onClose, popover])

  // Auto-dismiss the recover toast.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  /**
   * Checkpoint search runs in MAIN over every agent's turn ledger — the only
   * corpus that is both cross-workspace and small enough to scan. Debounced,
   * because it reads ~3 MB; only snippets come back, never turn bodies.
   */
  useEffect(() => {
    const search = cookrew().searchTurns
    if (typeof search !== 'function' || !searching) {
      setHits(new Map())
      return
    }
    const timer = setTimeout(() => {
      void search(query, 200)
        .then((matches) => {
          // Best hit per agent — the row shows one line, not a thread.
          const best = new Map<string, TurnMatch>()
          for (const match of matches) {
            const seen = best.get(match.terminalId)
            if (!seen || match.score > seen.score) best.set(match.terminalId, match)
          }
          setHits(best)
        })
        .catch(() => undefined)
    }, 150)
    return () => clearTimeout(timer)
  }, [query, searching])

  // One read of the log on open, then follow the live stream. Metadata only —
  // no conversation text ever crosses this wire (main/event-log.ts).
  useEffect(() => {
    const query = cookrew().queryEvents
    if (typeof query !== 'function') return
    void query({ limit: eventLimit })
      .then((list) => setEvents(list as FacetEvent[]))
      .catch(() => undefined)
    const off = cookrew().onEvent?.((event) =>
      setEvents((prior) => appendBoardEvent(prior, event as FacetEvent, eventLimit)),
    )
    return () => off?.()
  }, [eventLimit])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), RECOVER_TOAST_MS)
    return () => clearTimeout(timer)
  }, [toast])

  // ONE-TAP recover (Conductor ruling: no confirm sheet — recover is
  // non-destructive + reversible). Result → toast, mapped honestly.
  // A row click is a handoff, not an expand: select here, zoom there. The
  // canvas already owns the trace reader, the checkpoint rail and fork.
  //
  // The board is the whole machine and the canvas is one workspace of it, so
  // the handoff has to cross that gap: a row from another workspace switches
  // there first and lands on the card when the incoming canvas arrives
  // (cross-workspace-jump.ts). It used to do nothing at all — the zoom found
  // no card in the flow store, said so to the console, and the board closed
  // over the workspace the owner was already looking at.
  const open = (row: Row): void => {
    setSelected(row.id)
    if (!row.active) return
    openingRef.current = row.id
    setOpening(row.id)
    void jumpToNode(row.workspaceId, row.id).then((outcome) => {
      // A later tap owns the board now. The jump we started was superseded
      // rather than failed, so it gets no complaint and no close.
      if (openingRef.current !== row.id) return
      openingRef.current = null
      setOpening(null)
      // A miss is a card that could not be reached — the workspace refused the
      // switch, or the agent went away between the roster read and the
      // arrival. The board is the only surface that can say so; the console
      // warning behind it is not readable on a phone.
      if (outcome === 'missed') {
        setToast({ tone: 'warn', text: `Could not open “${row.name}” in ${row.workspaceName}` })
        return
      }
      onClose()
    })
  }

  // The clipboard stages from the ACTIVE canvas only (that is what a paste
  // reads) — picking a foreign-workspace row says so instead of no-opping.
  const toggle = (row: Row): void => {
    if (activeWorkspaceId !== null && row.workspaceId !== activeWorkspaceId) {
      setToast({
        tone: 'warn',
        text: `“${row.name}” lives in ${row.workspaceName} — switch there to clip it`,
      })
      return
    }
    togglePick(row.id)
  }

  /** COPY/CUT from the board: stage the shared selection, land on the
   *  canvas in CLIPBOARD mode where the tray shows what's staged. */
  const runClip = (cut: boolean): void => {
    const set = cookrew().teamClipSet
    if (!set || picked.size === 0) return
    void set([...picked], cut)
      .then(() => {
        setEditing(false)
        onClipStaged?.()
      })
      .catch((error: unknown) =>
        setToast({
          tone: 'error',
          text: error instanceof Error ? error.message : String(error),
        }),
      )
  }

  const recover = (row: Row): void => {
    const fn = cookrew().recoverAgent
    if (!fn || recovering !== null) return
    setRecovering(row.id)
    void fn(row.id)
      .then((result) => setToast(recoverToastFor(result)))
      .catch((error: unknown) =>
        setToast(recoverErrorToast(error instanceof Error ? error.message : String(error))),
      )
      .finally(() => setRecovering(null))
  }

  /** Element click: tick in edit mode, hand off to the canvas otherwise. */
  const openElement = (id: string): void => {
    if (editing) {
      togglePick(id)
      return
    }
    zoomToNode(id)
    onClose()
  }

  const renderElement = ({ node, snippet }: ItemHit): React.JSX.Element =>
    node.kind === 'note' ? (
      <NoteRow
        key={node.id}
        node={node as NoteNodeData}
        workspaceName={workspace?.name ?? ''}
        selected={editing ? picked.has(node.id) : selected === node.id}
        selectable={editing}
        match={snippet}
        onOpen={openElement}
      />
    ) : (
      <BrowserRow
        key={node.id}
        node={node as BrowserNodeData}
        thumb={thumbs[node.id]}
        workspaceName={workspace?.name ?? ''}
        selected={editing ? picked.has(node.id) : selected === node.id}
        selectable={editing}
        match={snippet}
        query={searching ? query : null}
        onOpen={openElement}
      />
    )

  const renderRow = (row: Row): React.JSX.Element => (
    <AgentRow
      key={row.id}
      row={row}
      now={now}
      selected={editing ? picked.has(row.id) : selected === row.id}
      recovering={recovering === row.id}
      opening={opening === row.id}
      canRecover={!editing && canRecover && recoverEligible(row)}
      hit={hits.get(row.id) ?? null}
      selectable={editing}
      exportState={editing ? null : exportStateOf(grants, row.id)}
      exportBusy={exportBusy === row.id}
      exportError={exportError[row.id] ?? null}
      onExport={(r) => void setExportable(r.id, r.name, true)}
      onUnexport={(r) => void setExportable(r.id, r.name, false)}
      onOpenGrants={onOpenGrants}
      onOpen={editing ? toggle : open}
      onRecover={recover}
    />
  )

  type BoardEntry = SearchEntry<Row>
  // Searching: sections by kind (board-sections.ts). At rest: the live crew,
  // then the workspace's browsers and notes, then the quiet behind a row.
  const boardEntries: BoardEntry[] = searching
    ? byTask
      ? kind === 'agent'
        ? []
        : searchEntries<Row>([], itemHits, kind)
      : searchEntries(results, itemHits, kind)
    : [
        ...(byTask ? [] : live.map((row): BoardEntry => ({ kind: 'agent', row }))),
        ...elements.map((node): BoardEntry => ({ kind: 'element', hit: { node, score: 0, snippet: null } })),
        ...(showQuiet ? quiet.map((row): BoardEntry => ({ kind: 'agent', row })) : []),
      ]
  const boardWindow = phoneBoardWindow(boardEntries, phoneRowLimit, phoneWindowed)
  const renderEntry = (entry: BoardEntry): React.JSX.Element => {
    switch (entry.kind) {
      case 'agent':
        return renderRow(entry.row)
      case 'element':
        return renderElement(entry.hit)
      case 'head':
        return (
          <div key={`head:${entry.of}`} className="roster-kind-head" role="presentation">
            <span>{KIND_WORDS[entry.of].many}</span>
            <span className="roster-kind-count">{entry.count}</span>
          </div>
        )
      case 'more':
        return (
          <button key={`more:${entry.of}`} type="button" className="roster-kind-more" onClick={() => pickKind(entry.of)}>
            All {entry.count} {KIND_WORDS[entry.of].many} →
          </button>
        )
    }
  }

  // A new query/facet/kind starts at the top of its own result set. Board
  // remounts reset naturally because this state belongs to the Board surface.
  useEffect(() => setPhoneRowLimit(PHONE_BOARD_PAGE_SIZE), [query, filter, kind])

  const showMore = (): void => {
    setPhoneRowLimit((current) => nextPhoneBoardLimit(boardEntries.length, current))
  }

  const toggleQuiet = (): void => {
    if (phoneWindowed && !showQuiet) {
      // The disclosure is reached only after the live/element rows. Mount the
      // first quiet page immediately instead of making the press look inert.
      setPhoneRowLimit((current) => current + PHONE_BOARD_PAGE_SIZE)
    }
    setShowQuiet((current) => !current)
  }

  return (
    <div
      className={variant === 'view' ? 'roster-view' : popover ? 'roster-pop' : 'tf-scrim'}
      onClick={variant === 'modal' ? onClose : undefined}
    >
      <div
        className={`tf-panel roster-panel${popover ? ' popover' : ''}`}
        onClick={(e) => e.stopPropagation()}
        onFocusCapture={(e) => {
          if ((e.target as Element).closest?.('.roster-search, .roster-facets')) setSearchHot(true)
        }}
        onBlurCapture={(e) => {
          const next = e.relatedTarget as Element | null
          if (!next?.closest?.('.roster-search, .roster-facets')) setSearchHot(false)
        }}
      >
        <div className="tf-head">
          <CrIcon name="agent" />
          <span className="tf-title">BOARD</span>
          <span className="roster-count">
            {searching
              ? foundWords(counts)
              : `${activeCount} active · ${roster.length} total`}
          </span>
          {/* Search ranks the crew by anything you remember — who they are, or
              what was said. It lives in the header's top-right and never grabs
              focus on its own: opening BOARD lands on the roster. Conversation
              text covers the LOADED workspace only. */}
          {popover ? (
            <button
              type="button"
              className={`cr-btn sm${editing ? ' primary' : ''}`}
              aria-pressed={editing}
              title={editing ? 'Done selecting' : 'Select agents to save or fork as a team'}
              onClick={() => setEditing(!editing)}
            >
              {editing ? 'DONE' : 'SELECT'}
            </button>
          ) : (
          <div className="roster-search">
            <CrIcon name="search" />
            <input
              className="roster-search-input"
              type="search"
              value={query}
              placeholder="Search agents, tasks, replies…"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) {
                  e.stopPropagation()
                  setQuery('')
                }
              }}
            />
            {searching && (
              <button className="cr-btn sm icon" title="Clear" onClick={() => setQuery('')}>
                <CrIcon name="close" />
              </button>
            )}
          </div>
          )}
          {variant === 'modal' && (
            <button className="cr-btn sm icon tf-close" title="Close" onClick={onClose}>
              <CrIcon name="close" />
            </button>
          )}
        </div>

        {!hasRegistry() && (
          <div className="tf-banner">
            REGISTRY API NOT WIRED YET — showing the active workspace only; the cross-workspace
            roster lands with Forge&apos;s registry.
          </div>
        )}

        <StrayPanes onSay={(text) => setToast({ tone: 'warn', text })} />

        {/* Facets from the registry + event log — structured narrowing, which
            is what these records can answer well. Conversation text is NOT
            here: the event log carries none by design. The full row shows
            while the search field is hot; at rest, only the chips that are
            ON — a list narrowed by something you cannot see is a list that
            looks short for no reason. */}
        {/* The popover IS the hot search: its box is focused to open it. */}
        {(searchHot || popover || filterActive(filter)) && (
          <FacetBar facets={facets} filter={filter} atRest={!searchHot} onChange={setFilter} />
        )}

        {/* What the search found, by kind: ALL is a few of each, a chip is all of one. */}
        {searching && results.length + itemHits.length > 0 && (
          <div className="roster-kinds" role="tablist" aria-label="Show">
            {(['all', ...KIND_ORDER] as const)
              .filter((k) => k === 'all' || counts[k] > 0)
              .map((k) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={kind === k}
                  className={`roster-kind${kind === k ? ' on' : ''}`}
                  onClick={() => pickKind(k)}
                >
                  {k === 'all' ? 'All' : KIND_WORDS[k].many}
                  <span className="roster-kind-count">
                    {k === 'all' ? results.length + itemHits.length : counts[k]}
                  </span>
                </button>
              ))}
          </div>
        )}

        {roster.length === 0 && elements.length === 0 ? (
          <div className="tf-role-note">No agents yet.</div>
        ) : searching ? (
          <div className="roster-list" ref={searchList}>
            {lanes && laneCount > 0 && (kind === 'all' || kind === 'agent') && (
              <TaskLanes lanes={lanes} query={query} opening={opening} focus={focus} onOpen={open} />
            )}
            {saysNothingMatches({ hits: results.length + itemHits.length + laneCount, actions: actionCount }) ? (
              <div className="tf-role-note">
                Nothing matches “{query.trim()}” — in any agent's name, current task or checkpoint
                history, or in this workspace's browsers and notes.
              </div>
            ) : (
              boardWindow.visible.map(renderEntry)
            )}
            {boardWindow.remaining > 0 && (
              <button className="roster-more" onClick={showMore}>
                + {boardWindow.remaining} MORE · SHOW
              </button>
            )}
          </div>
        ) : (
          <div className="roster-list">
            {lanes && <TaskLanes lanes={lanes} query="" opening={opening} focus={focus} onOpen={open} />}
            {lanes && elements.length > 0 && <div className="tl-elements-head">Browsers &amp; notes</div>}
            {boardWindow.visible.map(renderEntry)}

            {boardWindow.remaining > 0 && (
              <button className="roster-more" onClick={showMore}>
                + {boardWindow.remaining} MORE · SHOW
              </button>
            )}

            {/* The 228 collapse: agents that have never run a turn carry no
                information, so they fold behind one row instead of filling
                the panel. */}
            {quiet.length > 0 && (showQuiet || boardWindow.remaining === 0) && (
              <button className="roster-quiet" onClick={toggleQuiet}>
                {showQuiet ? `HIDE ${quiet.length} QUIET` : `+ ${quiet.length} QUIET · SHOW`}
              </button>
            )}
          </div>
        )}

        {/* Edit mode footer: COPY/CUT share the canvas clipboard (the same
            selection, the same tray); the fork sheet is the existing
            TeamForkPicker — not a second implementation of forking. */}
        {editing && (
          <div className="roster-edit-bar">
            <span className="roster-edit-count">{picked.size} SELECTED</span>
            <span className="roster-edit-spacer" />
            {/* COPY/CUT stage for the canvas's paste, and the canvas is
                retired: the popover offers only what still lands somewhere. */}
            {!popover && typeof cookrew().teamClipSet === 'function' && (
              <>
                <button
                  className="cr-btn sm"
                  disabled={picked.size === 0}
                  title="Copy the selection to the clipboard — lands on the canvas in CLIPBOARD mode"
                  onClick={() => runClip(false)}
                >
                  COPY
                </button>
                <button
                  className="cr-btn sm"
                  disabled={picked.size === 0}
                  title="Cut the selection — pasting moves it out of this workspace"
                  onClick={() => runClip(true)}
                >
                  CUT
                </button>
              </>
            )}
            <button
              className="cr-btn sm"
              disabled={picked.size === 0}
              title="Save the selection as a team, to start a workspace from later"
              onClick={() => setSavingTeam(true)}
            >
              SAVE TEAM
            </button>
            <button
              className="cr-btn sm"
              disabled={picked.size === 0 || !workspace}
              title={
                workspace
                  ? 'Fork the selected agents into a new workspace'
                  : 'Forking needs a loaded workspace'
              }
              onClick={() => setForkOpen(true)}
            >
              FORK TEAM
            </button>
          </div>
        )}

        {editing && savingTeam && (
          <TeamSaveBar
            onCancel={() => setSavingTeam(false)}
            onSave={async (name) => {
              await cookrew().teamSave(name, [...picked])
              setSavingTeam(false)
              setToast({ tone: 'ok', text: `Saved team ${name}. New workspace now offers it under FROM TEMPLATE.` })
            }}
          />
        )}

        {/* Recover result toast (agent-recover): honest mapping of the API
            result — ok / deferred-boot / legacy best-effort / error. */}
        {toast && (
          <div className="roster-toast" data-tone={toast.tone} role="status" aria-live="polite">
            {toast.text}
          </div>
        )}

        {forkOpen && workspace && (
          <TeamForkPicker workspace={workspace} seed={picked} onClose={() => setForkOpen(false)} />
        )}
      </div>

    </div>
  )
}

/** OR within a facet, AND across facets — chips, as people expect them. */
function FacetBar({
  facets,
  filter,
  atRest = false,
  onChange,
}: {
  facets: AgentFacets
  filter: AgentFilter
  /** Only the chips that are on, plus CLEAR — the row's face when the search is not hot. */
  atRest?: boolean
  onChange: (next: AgentFilter) => void
}): React.JSX.Element | null {
  const on = (key: keyof AgentFilter, value: string): boolean =>
    (filter[key] as string[]).includes(value)
  type Group = { key: keyof AgentFilter; items: { value: string; count: number; id?: string }[] }
  const every: Group[] = [
    { key: 'states', items: facets.states },
    { key: 'presets', items: facets.presets },
    { key: 'roles', items: facets.roles },
    { key: 'workspaceIds', items: facets.workspaces },
  ]
  const groups: Group[] = every.map((group) =>
    atRest
      ? { ...group, items: group.items.filter((item) => on(group.key, item.id ?? item.value)) }
      : group,
  )
  const active = groups.some((g) => filter[g.key].length > 0)
  if (!atRest && facets.presets.length + facets.roles.length + facets.workspaces.length === 0)
    return null

  const toggle = (key: keyof AgentFilter, value: string): void => {
    const current = filter[key] as string[]
    const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value]
    onChange({ ...filter, [key]: next } as AgentFilter)
  }

  return (
    <div className="roster-facets">
      {active && (
        <button className="cr-chip clickable" onClick={() => onChange(EMPTY_FILTER)}>
          CLEAR
        </button>
      )}
      {groups.map((group) =>
        group.items.map((item) => {
          // Workspaces filter by id but read as their name.
          const value = item.id ?? item.value
          const lit = on(group.key, value)
          return (
            <button
              key={`${group.key}:${value}`}
              className={`cr-chip clickable${lit ? ' amber' : ''}`}
              title={`${item.value} · ${item.count}`}
              onClick={() => toggle(group.key, value)}
            >
              {item.value} {item.count}
            </button>
          )
        }),
      )}
    </div>
  )
}
