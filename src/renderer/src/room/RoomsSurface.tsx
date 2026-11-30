import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { RoomView } from '../../../shared/rooms'
import { leaveProblemOf } from './MembersPanel'
import { SandboxRoomLine } from './SandboxRoomLine'
import { RoomsYoureIn, roomsYoureIn } from './RoomsYoureIn'
import { createRoomsStore, type RoomsStore } from './rooms-store'
import { memberNames, ownsRoom, type RoomsTransport } from './rooms-transport'
import './rooms.css'

// The sheet and the room are pressed for: their own chunks (the console's first load must not carry them).
const ShareSheet = lazy(() => import('./ShareSheet'))
const RoomView = lazy(() => import('./RoomView'))

/**
 * ROOMS ON THE DEVICES VIEW, BOTH ENDS (redesign 2026-11-30). One provider per
 * surface, handed that surface's transport (rooms-transport.ts · desktopRooms,
 * console/console-rooms.ts), gives the devices view two things:
 *
 *   actionOf(machine)   the room line on a sandbox's card (SandboxRoomLine), or nothing
 *   row                 Rooms you're in, at the top of the view
 *
 * and draws what they open over everything: the Share sheet (its owner's
 * only: anybody else pressing Share is shown the room) and the room.
 */

/** A machine as the card knows it: enough to tell a sandbox. */
export interface RoomsMachine {
  readonly id: string
  readonly name: string
  readonly sandboxOn?: string | null
  readonly sandboxCloud?: string | null
}

export interface RoomsSurfaceValue {
  readonly actionOf: (machine: RoomsMachine) => ReactNode
  readonly row: ReactNode
}

const RoomsContext = createContext<RoomsSurfaceValue | null>(null)
export const useRoomsSurface = (): RoomsSurfaceValue | null => useContext(RoomsContext)

const isSandbox = (machine: RoomsMachine): boolean => Boolean(machine.sandboxOn || machine.sandboxCloud)

/** How often "2m" on a card moves on. */
const CLOCK_MS = 30_000

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS)
    return () => clearInterval(timer)
  }, [])
  return now
}

type Sheet = { readonly deviceId: string; readonly name: string } | null

function RoomsOverlays({ store, transport, me, sheet, openId, now, onSheet, onOpen }: {
  store: RoomsStore
  transport: RoomsTransport
  me: string
  sheet: Sheet
  openId: string | null
  now: number
  onSheet: (sheet: Sheet) => void
  onOpen: (roomId: string | null) => void
}): React.JSX.Element {
  const state = useSyncExternalStore(store.subscribe, store.get, store.get)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const open = openId === null ? null : (state.rooms.find((one) => one.id === openId) ?? null)
  const inside = useMemo(() => (open ? transport.inside(open, me) : null), [transport, me, open?.id, open?.account, open?.deviceId]) // eslint-disable-line react-hooks/exhaustive-deps
  const shared = sheet === null ? null : store.roomOn(sheet.deviceId)
  const act = async (work: () => Promise<string | null>, after?: () => void): Promise<void> => {
    setBusy(true)
    setProblem(null)
    const why = await work()
    setBusy(false)
    setProblem(why)
    if (why === null) after?.()
  }
  useEffect(() => setProblem(null), [openId, sheet])
  return (
    <Suspense fallback={null}>
      {sheet && (
        <ShareSheet
          room={shared}
          workspace={sheet.name}
          me={me}
          now={now}
          busy={busy}
          problem={problem}
          onCancel={() => onSheet(null)}
          onInvite={(usernames) => {
            if (shared) void act(() => store.share(shared.id, usernames), () => onSheet(null))
          }}
        />
      )}
      {open && inside && (
        <RoomView
          room={open}
          me={me}
          sandbox={open.account === me ? 'Your sandbox' : 'Sandbox'}
          transport={inside}
          actions={{
            busy,
            problem,
            onTransfer: (username) => void act(() => store.transfer(open.id, username)),
            onRemove: (username) => void act(() => store.share(open.id, memberNames(open).filter((one) => one !== username))),
            onLeave: () => void act(async () => leaveProblemOf(open, me, await store.leave(open.id)), () => onOpen(null))
          }}
          onClose={() => onOpen(null)}
        />
      )}
    </Suspense>
  )
}

export function RoomsProvider({ transport, me, children }: { transport: RoomsTransport | null; me: string | null; children: ReactNode }): React.JSX.Element {
  const store = useMemo(() => (transport && me ? createRoomsStore(transport, me) : null), [transport, me])
  if (!store || !transport || !me) return <>{children}</>
  return (
    <RoomsBound store={store} transport={transport} me={me}>
      {children}
    </RoomsBound>
  )
}

function RoomsBound({ store, transport, me, children }: { store: RoomsStore; transport: RoomsTransport; me: string; children: ReactNode }): React.JSX.Element {
  const state = useSyncExternalStore(store.subscribe, store.get, store.get)
  useEffect(() => store.watch(), [store])
  const now = useNow()
  const [sheet, setSheet] = useState<Sheet>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const value = useMemo<RoomsSurfaceValue>(() => {
    const actionOf = (machine: RoomsMachine): ReactNode => {
      const room = state.rooms.find((one) => one.deviceId === machine.id) ?? null
      if (room === null && !isSandbox(machine)) return null
      const owner = room === null ? true : ownsRoom(room, me)
      return (
        <SandboxRoomLine
          room={room}
          glance={room ? (state.glances[room.id] ?? null) : null}
          canShare={owner}
          now={now}
          // A member's Share is the room itself: only its owner invites.
          onShare={() => (room !== null && !owner ? setOpenId(room.id) : setSheet({ deviceId: machine.id, name: machine.name }))}
          onOpen={() => room && setOpenId(room.id)}
        />
      )
    }
    const row =
      roomsYoureIn(state.rooms, me).length === 0 ? null : (
        <div className="cr-rooms-top">
          <RoomsYoureIn rooms={state.rooms} me={me} glances={state.glances} now={now} onOpen={(room: RoomView) => setOpenId(room.id)} />
        </div>
      )
    return { actionOf, row }
  }, [state, me, now])
  return (
    <RoomsContext.Provider value={value}>
      {children}
      <RoomsOverlays store={store} transport={transport} me={me} sheet={sheet} openId={openId} now={now} onSheet={setSheet} onOpen={setOpenId} />
    </RoomsContext.Provider>
  )
}
