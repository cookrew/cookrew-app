import { modalOpen } from '../modal-open'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CrIcon } from '../icons'
import { MachineFrame } from './MachineFrame'
import { groupsOf } from './DevicesAgents'
import { listenCanvasPick, pickKey, samePick, type PickGroup, type PickSpot } from './agent-keys'
import { focusPickBox, revealIn, useAgentKeys } from './use-agent-keys'
import { DEFAULT_SCREEN_ASPECT, fitScale, machineFrameOf, machinesAt, type Pos } from './zoom-layout'
import type { MachineView } from './zoom-model'
import type { InkStatus } from './ink-status'
import { InkAvatar } from './InkAvatar'
import './zoom.css'
import './devices-canvas.css'
import './bar-groups.css'

// A machine's agent's card, read and answered through that machine: its own chunk, pressed for
// (it carries the card's parts, which the console's first load must not: tests/console-first-load.test.ts).
const DevicesPickCard = lazy(() => import('./DevicesPickCard'))

/**
 * THE ACCOUNT'S DEVICES, WITH NO MACHINE ENTERED (owner 2026-11-12: at devices
 * no machine has been entered yet). The console's Devices level: every machine of
 * the account a peer, each the same frame the desktop's devices stop draws
 * (MachineFrame), in the same row (zoom-layout.ts · machinesAt), none of them
 * the one the view is "on". Drawing it from inside one machine made the
 * frames' size and the title follow whichever machine had been entered.
 *
 * The bar at the foot is the zoom's bar at its DEVICES stop: WORKSPACES,
 * ARTIFACTS and AGENTS go into a machine (the first that can be read), and a
 * machine or one of its tiles goes into that one.
 *
 * WORKED AS THE DESKTOP WORKS ITS OWN MACHINE (owner, 2026-11-28): a face pops
 * that agent's card (the desktop's floating card, RemotePickCard.tsx) and the
 * same face again, or the card's face, opens the agent in full; Tab and the
 * arrows walk the agents across the machines (use-agent-keys.ts); Esc or a
 * press outside closes the card.
 */

/**
 * THE BAR'S AGENTS ON THE CONSOLE'S DEVICES LEVEL: WHAT NEEDS YOU, ON EVERY
 * MACHINE (owner 2026-12-05: the console's Devices works as the desktop's).
 * The desktop's bar groups are its human-in-the-loop inbox (BarGroups.tsx,
 * bar-inbox.ts · agentInbox, remote-hitl.ts for its other machines): an agent
 * waiting on you first, then one with a reply not read. The console reads the
 * same faces off the machines it draws: their screens' agents, by the status
 * each face already wears (ink-status.ts: `waiting`, and `done` = a reply not
 * read). A shared sandbox and a machine it cannot read hold nothing.
 *
 * Pure; here, not a file of its own: the console's first load counts its files
 * (tests/console-first-load.test.ts).
 */

export interface InboxMachine {
  readonly id: string
  readonly name: string
  readonly marks: readonly {
    readonly id: string
    readonly name: string
    readonly agents?: readonly { readonly id: string; readonly name: string; readonly preset: string; readonly orch: boolean; readonly status: InkStatus; readonly line?: string }[]
  }[]
}

export interface CanvasInboxEntry {
  readonly spot: PickSpot
  readonly key: string
  readonly name: string
  readonly preset: string
  readonly orch: boolean
  readonly status: InkStatus
  readonly why: 'waiting' | 'reply'
  readonly machineName: string
  readonly workspaceName: string
}

/** Every drawn agent that needs you, waiting first, each machine's in the order its screen draws them. */
export function canvasInbox(machines: readonly InboxMachine[]): CanvasInboxEntry[] {
  const all = machines.flatMap((m) =>
    m.marks.flatMap((ws) =>
      (ws.agents ?? []).flatMap((a): CanvasInboxEntry[] => {
        const why = a.status === 'waiting' ? 'waiting' : a.status === 'done' ? 'reply' : null
        if (why === null) return []
        const spot = { machine: m.id, workspace: ws.id, agent: a.id }
        return [{ spot, key: `${m.id}|${a.id}`, name: a.name, preset: a.preset, orch: a.orch, status: a.status, why, machineName: m.name, workspaceName: ws.name }]
      })
    )
  )
  return [...all.filter((e) => e.why === 'waiting'), ...all.filter((e) => e.why === 'reply')]
}

/** What a face in the bar says of itself: who, why, where. */
export const inboxLabel = (e: CanvasInboxEntry): string => `${e.name}, ${e.why === 'waiting' ? 'needs you' : 'replied'}, in ${e.workspaceName} on ${e.machineName}`

/** A page of the stack: as many as it shows, and the "+N" that turns to the next ("–" back to the first). */
export function inboxPage(total: number, size: number, page: number): { start: number; end: number; more: string | null; next: number } {
  if (total <= size) return { start: 0, end: total, more: null, next: 0 }
  const pages = Math.ceil(total / size)
  const at = ((page % pages) + pages) % pages
  const start = at * size
  const end = Math.min(total, start + size)
  const last = at === pages - 1
  return { start, end, more: last ? '–' : `+${total - end}`, next: last ? 0 : at + 1 }
}

export interface CanvasMachine {
  readonly view: MachineView
  /** Why it cannot be gone into, as the one thing to do; null when it can. */
  readonly say: string | null
  readonly caption: string
  /** Where it stands for this page (the console's live, locked, offline…), on its frame as `data-standing`. */
  readonly standing: string
  /** Can it be gone into from here at all: a locked one can (it asks for proof), an offline one cannot. */
  readonly openable: boolean
  /**
   * Another account's sandbox, shared with this one (zoom/shared-sandbox.ts): a press goes to
   * `onShared`, never in as this account's machine, and the canvas hangs no action on it.
   */
  readonly shared?: boolean
  /** The shared sandbox the address names (the console's ?sandbox=). */
  readonly selected?: boolean
}

export interface FramePress {
  readonly onEnter: (machineId: string, workspaceId: string | null, side: EnterSide, agentId?: string | null) => void
  readonly onShared?: (machineId: string) => void
  readonly openingId: string | null
}

/** What a press on a frame, or on one of its workspaces, does: into the account's machine, or to a shared one's place. */
export function framePresses(m: CanvasMachine, press: FramePress): { open: () => void; workspace: (id: string) => void } {
  if (m.shared) {
    const go = (): void => {
      if (press.openingId === null) press.onShared?.(m.view.id)
    }
    return { open: go, workspace: go }
  }
  return {
    open: () => press.onEnter(m.view.id, null, 'agents'),
    workspace: (id) => {
      if (press.openingId === null) press.onEnter(m.view.id, id, 'agents')
    }
  }
}

export type EnterSide = 'agents' | 'items'

export interface CanvasPlace {
  readonly frame: { w: number; h: number }
  /** Each machine's frame centre, in order: the first at the origin. */
  readonly at: Pos[]
  /** The camera: scale and where the origin lands on screen. */
  readonly s: number
  readonly x: number
  readonly y: number
}

/** Room the bar at the foot takes, in px: the row is framed above it. */
export const BAR_ROOM = 96
/** With the prompt's box open under the bar (the desktop's devices stop: the bar, then the box). */
export const BAR_AND_PROMPT_ROOM = 150

/** Where every machine stands and how the whole row is framed in a view `w` × `h`, `foot` px kept for the bar. */
export function canvasOf(count: number, narrow: boolean, w: number, h: number, foot: number = BAR_ROOM): CanvasPlace {
  const frame = machineFrameOf({ screen: { w: DEFAULT_SCREEN_ASPECT, h: 1, cy: 0 } }, narrow)
  const row = machinesAt(Math.max(0, count - 1), frame, narrow)
  const room = { w, h: Math.max(1, h - foot) }
  const s = fitScale(row.box, room.w, room.h)
  return { frame, at: [{ x: 0, y: 0 }, ...row.at].slice(0, Math.max(1, count)), s, x: room.w / 2 - s * row.box.cx, y: room.h / 2 - s * row.box.cy }
}

function useSize(): [React.RefObject<HTMLDivElement>, { w: number; h: number }] {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 1000, h: 700 })
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return undefined
    const read = (): void => setSize((old) => (old.w === el.clientWidth && old.h === el.clientHeight ? old : { w: el.clientWidth, h: el.clientHeight }))
    read()
    const seen = new ResizeObserver(read)
    seen.observe(el)
    return () => seen.disconnect()
  }, [])
  return [box, size]
}

const NO_BIND = (): ((el: HTMLElement | null) => void) => () => undefined

const NO_GAUGE = (): React.ReactNode => null

/** The agents the keys walk on the level: every lit machine's, workspace by workspace, as drawn. */
const groupsOfCanvas = (machines: readonly CanvasMachine[]): PickGroup[] => machines.filter((m) => m.say === null && !m.shared).flatMap((m) => groupsOf(m.view.id, m.view.marks))

/** The machines whose agents the bar's AGENTS group reads: lit, and this account's own. */
const inboxMachines = (machines: readonly CanvasMachine[]): CanvasMachine[] => machines.filter((m) => m.say === null && !m.shared)

/** What the prompt's box is handed (the console's, ConsolePrompt.tsx): the machines it can make an agent on, and the last agent stood on. */
export interface CanvasPromptPlace {
  readonly machines: readonly CanvasMachine[]
  /** The agent whose card is up, or was last: a new agent goes to its workspace first. */
  readonly near: PickSpot | null
  readonly narrow: boolean
  /** Fold the box away (Esc in it, as the desktop's). */
  readonly fold: () => void
}

/** The bar's faces per page: a phone 3, the desktop 5 beside the word (bar-inbox.ts · groupSize). */
const barFaces = (narrow: boolean): number => (narrow ? 3 : 5)

/** A machine's mark on a face: its name's first letter (remote-hitl.ts · machineMark). */
const markOf = (name: string): string => Array.from(name.trim())[0]?.toUpperCase() ?? '?'

export function DevicesCanvas({ machines, onEnter, onShared, gaugeOf = NO_GAUGE, openingId = null, cards = true, extras = [], onNewDevice, actionOf, prompt }: {
  machines: readonly CanvasMachine[]
  /**
   * The prompt's box under the bar, and its face at the bar's end (the desktop's devices stop):
   * drawn by the caller, which can make an agent on a machine (the console's ConsolePrompt.tsx).
   */
  prompt?: (place: CanvasPromptPlace) => React.ReactNode
  extras?: readonly React.ReactElement[]
  onNewDevice?: () => void
  /** The account's own machine's action (a sandbox's Remove): never asked of a shared one. */
  actionOf?: (machine: MachineView) => React.ReactNode
  /** A shared sandbox pressed (its frame, its workspace or a face): where this surface shows it. */
  onShared?: (machineId: string) => void
  /** The machine being gone into: it stays lit, the others step back, and nothing more can be pressed. */
  openingId?: string | null
  /** Into a machine: at its workspaces, a workspace's agents or artifacts, or an agent in full. */
  onEnter: (machineId: string, workspaceId: string | null, side: EnterSide, agentId?: string | null) => void
  /** False where no machine can be called from this page: a face then goes into its workspace. */
  cards?: boolean
  /**
   * A readable machine's gauge line, from the caller: the zoom's gauges read
   * through the app's calls (gauge-store.ts), which the console's first load
   * must not carry (tests/console-first-load.test.ts).
   */
  gaugeOf?: (machine: MachineView) => React.ReactNode
}): React.JSX.Element {
  const [box, size] = useSize()
  const narrow = size.w < 760
  // The box stands open under the bar on a desktop's width, folded into its face on a phone's (the desktop's own default).
  const [promptOpen, setPromptOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 760)
  const boxShown = prompt !== undefined && promptOpen && openingId === null
  const place = canvasOf(machines.length + extras.length, narrow, size.w, size.h, boxShown ? BAR_AND_PROMPT_ROOM : BAR_ROOM)
  // The bar goes into this account's own machines only: a shared sandbox is not one to step into.
  const front = machines.find((m) => m.say === null && !m.shared) ?? null
  const frontWorkspace = front?.view.marks[0]?.id ?? null
  const go = (side: EnterSide | 'workspaces'): void => {
    if (!front || openingId !== null) return
    if (side === 'workspaces') onEnter(front.view.id, null, 'agents')
    else onEnter(front.view.id, frontWorkspace, side)
  }
  // ── THE AGENT A FACE OR THE KEYS STAND ON: its card pops (as at the desktop's devices stop) ──
  const [picked, setPicked] = useState<{ spot: PickSpot; keys: boolean; bar?: boolean } | null>(null)
  const pickedNow = useRef(picked)
  pickedNow.current = picked
  // The last agent stood on: the prompt's box makes a new agent in its workspace first.
  const [near, setNear] = useState<PickSpot | null>(null)
  useEffect(() => {
    if (picked) setNear(picked.spot)
  }, [picked])
  /**
   * Every press on the page, counted as it goes down (before a card's own outside press, which
   * this canvas's listener precedes), and the card that closed last with the press that closed it:
   * the press that closes a card before its click lands on the bar is the same press, however long held.
   */
  const presses = useRef(0)
  useEffect(() => {
    const down = (): void => {
      presses.current += 1
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [])
  const closed = useRef<{ key: string; press: number } | null>(null)
  const clearPick = useCallback((): void => {
    const was = pickedNow.current
    closed.current = was ? { key: pickKey(was.spot), press: presses.current } : null
    setPicked(null)
  }, [])
  const groupsNow = useRef<PickGroup[]>([])
  groupsNow.current = groupsOfCanvas(machines)
  const ringSig = groupsNow.current.flatMap((g) => g.agents.map((agent) => pickKey({ machine: g.machine, agent }))).join(' ')
  // An agent gone, its machine no longer read, or one being opened: the card goes with it.
  useEffect(() => {
    if (picked && (openingId !== null || !ringSig.split(' ').includes(pickKey(picked.spot)))) setPicked(null)
  }, [ringSig, picked, openingId])
  const openPicked = (spot: PickSpot): void => {
    setPicked(null)
    onEnter(spot.machine, spot.workspace, 'agents', spot.agent)
  }
  /** A face pressed: its card pops; the same face again is the agent in full. */
  const pickFace = (spot: PickSpot): void => {
    if (openingId !== null) return
    // A shared sandbox's face is no card of this account's: it goes where the sandbox is shown.
    if (machines.some((m) => m.shared && m.view.id === spot.machine)) return onShared?.(spot.machine)
    if (!cards) return onEnter(spot.machine, spot.workspace, 'agents')
    if (samePick(pickedNow.current?.spot ?? null, spot)) return openPicked(spot)
    setPicked({ spot, keys: false })
  }
  /**
   * A face in the bar's AGENTS group pressed: its card pops over the bar; again, the agent in full.
   * A card up is closed by the press itself (ShelfCard.tsx · useOutsidePress) before the click
   * lands, so the same face pressed just after its card closed is that second press.
   */
  const pickBarFace = (spot: PickSpot): void => {
    if (openingId !== null) return
    const was = closed.current
    if (samePick(pickedNow.current?.spot ?? null, spot) || (was !== null && was.key === pickKey(spot) && was.press === presses.current)) {
      closed.current = null
      return openPicked(spot)
    }
    setPicked({ spot, keys: false, bar: true })
  }
  // Asked for from outside the canvas (the header's search): stood on as the keys stand, its screen brought to it.
  useEffect(
    () =>
      listenCanvasPick((spot) => {
        if (openingId !== null) return false
        if (!groupsNow.current.some((g) => g.machine === spot.machine && g.workspace === spot.workspace && g.agents.includes(spot.agent))) return false
        setPicked({ spot, keys: true })
        return true
      }),
    [openingId]
  )
  useAgentKeys({
    stop: () => (cards && openingId === null ? 'devices' : null),
    groups: () => groupsNow.current,
    picked: () => pickedNow.current?.spot ?? null,
    pick: (spot) => setPicked({ spot, keys: true }),
    root: () => box.current
  })
  const faceEl = (spot: PickSpot): HTMLElement | null => box.current?.querySelector<HTMLElement>(`[data-pick="${CSS.escape(pickKey(spot))}"]`) ?? null
  // Where the keys went is brought into view, and the caret into the card's box.
  useEffect(() => {
    if (!picked?.keys) return undefined
    const face = faceEl(picked.spot)
    const scroller = face?.closest<HTMLElement>('.da-scroll')
    if (face && scroller) revealIn(scroller, face)
    // The card's chunk may still be on its way at the first pick (a slow link): wait for it up to ~3 s.
    return focusPickBox(document, '.zv-pick-card .zv-reply input', 180)
  }, [picked]) // eslint-disable-line react-hooks/exhaustive-deps
  // Esc closes the card first, from its box too; a press outside on the level only closes it (ShelfCard.tsx · useOutsidePress).
  useEffect(() => {
    if (!picked) return undefined
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || modalOpen()) return
      // The header's search and ⋯ and the prompt's box take their own Esc: it is not the card's too.
      if ((e.target as Element | null)?.closest?.('.cr-board-search, .cr-more, .dc-prompt')) return
      e.preventDefault()
      setPicked(null)
      if ((e.target as Element | null)?.closest?.('.zv-pick-card')) (e.target as HTMLElement).blur?.()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [picked])
  // The level's own paper, frames and faces: a press there only closes the card (its click is eaten).
  // The bar and the prompt's box are not the level: a press on them does what it does.
  const pressedOutside = useCallback(
    (target: EventTarget | null): boolean => target instanceof Element && (box.current?.contains(target) ?? false) && target.closest('.zv-controls, .dc-prompt') === null,
    []
  )
  const barFaceEls = useRef(new Map<string, HTMLElement>())
  const pickCard = (): React.ReactNode => {
    if (!picked) return null
    const { spot } = picked
    const m = machines.find((one) => one.view.id === spot.machine)
    const agent = m?.view.marks.find((one) => one.id === spot.workspace)?.agents?.find((one) => one.id === spot.agent)
    if (!m || !agent) return null
    return (
      <Suspense fallback={null}>
        <DevicesPickCard
          key={pickKey(spot)}
          view={{ w: size.w, h: size.h, narrow }}
          machine={{ id: m.view.id, name: m.view.name, os: m.view.os ?? null }}
          workspace={spot.workspace}
          agent={agent}
          anchor={picked.bar ? (barFaceEls.current.get(pickKey(spot)) ?? faceEl(spot)) : faceEl(spot)}
          onOpen={() => openPicked(spot)}
          // Its browsers and notes are in its workspace's artifacts there.
          onItem={() => {
            setPicked(null)
            onEnter(spot.machine, spot.workspace, 'items')
          }}
          onOutside={pressedOutside}
          onClose={clearPick}
        />
      </Suspense>
    )
  }
  // ── THE BAR'S AGENTS: what needs you, on every machine drawn (canvas-inbox.ts) ──
  const inbox = canvasInbox(inboxMachines(machines).map((m) => ({ id: m.view.id, name: m.view.name, marks: m.view.marks })))
  const [inboxAt, setInboxPage] = useState(0)
  const page = inboxPage(inbox.length, barFaces(narrow), inboxAt)
  const manyMachines = new Set(inbox.map((e) => e.spot.machine)).size > 1
  const barFace = (e: CanvasInboxEntry): React.JSX.Element => {
    const open = picked?.bar === true && samePick(picked.spot, e.spot)
    return (
      <button
        key={e.key}
        ref={(el) => {
          if (el) barFaceEls.current.set(e.key, el)
          else barFaceEls.current.delete(e.key)
        }}
        type="button"
        className={`zv-gf agent ${e.why}${open ? ' open' : ''}`}
        aria-label={inboxLabel(e)}
        title={inboxLabel(e)}
        disabled={openingId !== null}
        onClick={() => pickBarFace(e.spot)}
      >
        {/* The bar's own face, as the desktop's (BarRemote.tsx · avatarOf): bar-groups.css sizes it. */}
        <InkAvatar id={e.spot.agent} preset={e.preset} orch={e.orch} status={e.status} />
        {e.why === 'waiting' && <span className="zv-gf-dot" aria-hidden="true" />}
        {manyMachines && <span className="zv-gf-mc" aria-hidden="true">{markOf(e.machineName)}</span>}
      </button>
    )
  }
  const inboxFaces = inbox.slice(page.start, page.end).map(barFace)
  const style = { '--zv-k-devices': place.s.toFixed(4) } as React.CSSProperties
  return (
    <div className="zv-root dc-canvas" ref={box} style={style} data-testid="devices-canvas" data-opening={openingId !== null || undefined} data-prompt={boxShown || undefined}>
      <div className="zv-overview dc-overview">
        <div className="dc-world" style={{ transform: `translate(${place.x.toFixed(1)}px, ${place.y.toFixed(1)}px) scale(${place.s.toFixed(4)})` }}>
          {machines.map((m, i) => {
            const at = place.at[i] ?? { x: 0, y: 0 }
            const press = framePresses(m, { onEnter, onShared, openingId })
            return (
              <div
                key={m.view.id}
                className="dc-machine"
                data-standing={m.standing}
                data-shared={m.shared || undefined}
                data-selected={m.selected || undefined}
                data-opening={m.view.id === openingId || undefined}
                style={{ transform: `translate(${at.x - place.frame.w / 2}px, ${at.y - place.frame.h / 2}px)` }}
              >
                <MachineFrame
                  machine={m.view}
                  frame={place.frame}
                  // A workspace card's px drawn 1:1 on screen: its faces the size they are in a card (DevicesAgents.tsx).
                  agentK={1 / place.s}
                  say={m.say}
                  caption={m.caption}
                  // Gauges are read through the machine's own door, which a shared sandbox does not open to a member.
                  gauge={m.say === null && !m.shared ? gaugeOf(m.view) : null}
                  // AN OWNER'S ACTION NEVER HANGS ON ANOTHER ACCOUNT'S SANDBOX, whatever the caller hands in.
                  action={m.shared ? undefined : actionOf?.(m.view)}
                  openable={m.openable && openingId === null}
                  picked={picked && picked.spot.machine === m.view.id ? pickKey(picked.spot) : null}
                  onPick={pickFace}
                  bind={NO_BIND}
                  onOpen={press.open}
                  onOpenWorkspace={press.workspace}
                />
              </div>
            )
          })}
          {extras.map((tile, i) => {
            const at = place.at[machines.length + i] ?? { x: 0, y: 0 }
            return (
              <div key={tile.key} className="zv-device-extra" style={{ width: place.frame.w, minHeight: place.frame.h, transform: `translate(${at.x - place.frame.w / 2}px, ${at.y - place.frame.h / 2}px)` }}>
                {tile}
              </div>
            )
          })}
        </div>
      </div>
      {onNewDevice && (
        <button type="button" className="zv-new-workspace" disabled={openingId !== null} onClick={onNewDevice}>
          <span aria-hidden="true">＋</span> New device
        </button>
      )}
      <nav className="zv-controls" aria-label="Semantic zoom">
        <button type="button" className="zv-back" disabled aria-label="Zoom out">‹</button>
        <div className="zv-zoom-control">
          <div className="zv-stops">
            <button type="button" aria-current="step" aria-label="devices">
              <CrIcon name="device" className="zv-stop-ic" />
              <span className="zv-stop-word">devices</span>
            </button>
            <button type="button" aria-label="workspaces" disabled={!front || openingId !== null} onClick={() => go('workspaces')}>
              <CrIcon name="canvas" className="zv-stop-ic" />
              <span className="zv-stop-word">workspaces</span>
            </button>
            <div className="zv-groups" role="group" aria-label="Artifacts or agents">
              {(['items', 'agents'] as const).map((one) => {
                const name = one === 'items' ? 'artifacts' : 'agents'
                const faces = one === 'agents' ? inboxFaces : []
                return (
                  <div key={one} className={`zv-group ${one} ${faces.length ? 'full' : 'empty'}`} role="group" aria-label={one === 'agents' && inbox.length ? `${name}: ${inbox.length} need you` : name}>
                    <button type="button" className="zv-group-stop" aria-label={name} disabled={!front || frontWorkspace === null || openingId !== null} onClick={() => go(one)}>
                      <span className="zv-group-word">{name}</span>
                    </button>
                    {faces.length > 0 && <span className="zv-group-stack">{faces}</span>}
                    {faces.length > 0 && page.more && (
                      <button type="button" className="zv-group-more" title={page.more === '–' ? 'Back to the first' : `${inbox.length - page.end} more`} aria-label={page.more === '–' ? 'Back to the first' : `${inbox.length - page.end} more`} onClick={() => setInboxPage(page.next)}>
                        {page.more}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
        {/* The prompt's face, at the bar's end (prompt/face-slot.ts): a new agent's dashed ring; a press opens or folds its box. */}
        {prompt && (
          <span className="zv-face-slot">
            <button type="button" className="dc-seed" aria-label={boxShown ? 'Fold the prompt' : 'New agent'} aria-expanded={boxShown} title={boxShown ? 'Fold the prompt' : 'New agent'} disabled={openingId !== null} onClick={() => setPromptOpen((was) => !was)}>
              <span aria-hidden="true">＋</span>
            </button>
          </span>
        )}
      </nav>
      {boxShown && prompt?.({ machines: inboxMachines(machines), near, narrow, fold: () => setPromptOpen(false) })}
      {pickCard()}
    </div>
  )
}
