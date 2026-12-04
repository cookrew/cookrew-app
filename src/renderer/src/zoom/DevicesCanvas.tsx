import { modalOpen } from '../modal-open'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CrIcon } from '../icons'
import { MachineFrame } from './MachineFrame'
import { groupsOf } from './DevicesAgents'
import { pickKey, samePick, type PickGroup, type PickSpot } from './agent-keys'
import { focusPickBox, revealIn, useAgentKeys } from './use-agent-keys'
import { DEFAULT_SCREEN_ASPECT, fitScale, machineFrameOf, machinesAt, type Pos } from './zoom-layout'
import type { MachineView } from './zoom-model'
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

/** Where every machine stands and how the whole row is framed in a view `w` × `h`. */
export function canvasOf(count: number, narrow: boolean, w: number, h: number): CanvasPlace {
  const frame = machineFrameOf({ screen: { w: DEFAULT_SCREEN_ASPECT, h: 1, cy: 0 } }, narrow)
  const row = machinesAt(Math.max(0, count - 1), frame, narrow)
  const room = { w, h: Math.max(1, h - BAR_ROOM) }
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

export function DevicesCanvas({ machines, onEnter, onShared, gaugeOf = NO_GAUGE, openingId = null, cards = true, extras = [], onNewDevice, actionOf }: {
  machines: readonly CanvasMachine[]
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
  const place = canvasOf(machines.length + extras.length, narrow, size.w, size.h)
  // The bar goes into this account's own machines only: a shared sandbox is not one to step into.
  const front = machines.find((m) => m.say === null && !m.shared) ?? null
  const frontWorkspace = front?.view.marks[0]?.id ?? null
  const go = (side: EnterSide | 'workspaces'): void => {
    if (!front || openingId !== null) return
    if (side === 'workspaces') onEnter(front.view.id, null, 'agents')
    else onEnter(front.view.id, frontWorkspace, side)
  }
  // ── THE AGENT A FACE OR THE KEYS STAND ON: its card pops (as at the desktop's devices stop) ──
  const [picked, setPicked] = useState<{ spot: PickSpot; keys: boolean } | null>(null)
  const pickedNow = useRef(picked)
  pickedNow.current = picked
  const clearPick = useCallback((): void => setPicked(null), [])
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
      e.preventDefault()
      setPicked(null)
      if ((e.target as Element | null)?.closest?.('.zv-pick-card')) (e.target as HTMLElement).blur?.()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [picked])
  const pressedOutside = useCallback((target: EventTarget | null): boolean => target instanceof Node && (box.current?.contains(target) ?? false), [])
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
          anchor={faceEl(spot)}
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
  const style = { '--zv-k-devices': place.s.toFixed(4) } as React.CSSProperties
  return (
    <div className="zv-root dc-canvas" ref={box} style={style} data-testid="devices-canvas" data-opening={openingId !== null || undefined}>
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
              {(['items', 'agents'] as const).map((one) => (
                <div key={one} className={`zv-group ${one} empty`}>
                  <button type="button" className="zv-group-stop" aria-label={one === 'items' ? 'artifacts' : 'agents'} disabled={!front || frontWorkspace === null || openingId !== null} onClick={() => go(one)}>
                    <span className="zv-group-word">{one === 'items' ? 'artifacts' : 'agents'}</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </nav>
      {pickCard()}
    </div>
  )
}
