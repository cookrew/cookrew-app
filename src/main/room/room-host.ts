import path from 'node:path'
import { readRoomTarget, ROOM_TARGET_FILE, roomTargetNow } from './room-target'
import { parseBootFile } from '../../shared/sandbox'
import type { RoomAuthor } from '../../shared/room'
import { harnessOfCommand, harnessOfPreset } from '../../shared/harness-catalog'
import type { CanvasNode } from '../../shared/model'
import type { RoomAskOptions } from './room-agent'
import type { RoomState } from '../../shared/rooms'
import { fsBootDir } from '../sandbox-boot'
import type { V2GuestClaims } from '../v2-call-token'
import { createGuestGate } from './guest-gate'
import { roomDiff } from './room-diff'
import { createRoomLog, ROOM_CHAT_FILE, ROOM_DIR_NAME } from './room-log'
import { createRoomCards, type RoomCardsDeps } from './room-cards'
import { createRoomCollab, ROOM_COLLAB_FILE, type HostedVerdict } from './room-collab'
import { createRoomGrants, ROOM_GRANTS_FILE } from './room-grants'
import { createRoomMembers } from './room-members'
import { createRoomService, type RoomStateRead, type StateReadOptions } from './room-service'
import type { RoomDoor } from './routes'
import type { WorkAgent } from './room-work'

/**
 * THE ROOM, ON A SANDBOX DEVICE ONLY (S6): made when the template started this
 * Cookrew with COOKREW_SANDBOX_BOOT naming a boot directory; on any other
 * computer there is none and every room route answers 404.
 *
 * The room's workspace folder and agent are the ones the boot made (boot.json,
 * state.json · cardId). The card is looked up at each ask, not once: the room
 * exists from launch, the agent a minute later.
 */

export interface RoomHostDeps {
  /** COOKREW_SANDBOX_BOOT, as the process was started with it. */
  readonly bootDir: string | undefined
  /** `~/.cookrew`. */
  readonly cookrewDir: string
  /** This device's account: the owner's username and this sandbox's device id. */
  readonly account: () => { readonly username: string; readonly deviceId: string } | null
  /** The guest list on this device's registry row; null when it cannot be read. */
  readonly guestsOf: (deviceId: string, signal: AbortSignal) => Promise<readonly string[] | null>
  /**
   * The room's state on the same row (`sandbox.roomState`): null when the row
   * was read and does not say (a registry or row from before the room had a
   * state); THROWS when the registry could not be read at all.
   */
  readonly stateOf?: (deviceId: string, signal: AbortSignal) => Promise<RoomState | null>
  /** The pass checked; 'unreachable' when cookrew.dev's keys could not be read to check it (guest-gate.ts). */
  readonly verifyGuest: (pass: string) => Promise<V2GuestClaims | null | 'unreachable'>
  /**
   * The ONE terminal card of this name in that workspace, when state.json does
   * not name the card yet; null when there is none, or more than one.
   */
  readonly cardNamed: (name: string, workspaceId: string) => string | null
  /** Ask that card, the phone's /ask way; its reply. */
  readonly ask: (cardId: string, prompt: string, asker: RoomAuthor, options?: RoomAskOptions) => Promise<string>
  /**
   * What the REGISTRY says of this device (room-collab.ts · HostedVerdict): a
   * Cookrew Cloud hosted sandbox whose room is this owner's and open. Absent:
   * not hosted (collaboration never turns on).
   */
  readonly hostedOf?: (signal: AbortSignal, order: { readonly orderId: string; readonly account: string }) => Promise<HostedVerdict>
  /** How the card is doing (its turn phase), or 'offline'. */
  readonly cardStatus: (cardId: string) => string
  /** Is this a card of this machine still? A share's card that was closed gives the room back to the boot's. */
  readonly cardExists: (cardId: string) => boolean
  /** The workspace that card is in; null when it is in none. A member's reads of the canvas are scoped to it. */
  readonly workspaceOf?: (cardId: string) => string | null
  /**
   * The canvas a member may use (room-cards.ts), around the room's card; absent: a member sees the agent alone.
   * Who made a card that names no creator (the owner) and the grants file are this host's.
   */
  readonly cards?: Omit<RoomCardsDeps, 'roomCard' | 'cardStatus' | 'now' | 'owner' | 'grants'>
}

export const ROOM_STATE_DEADLINE_MS = 3_000

/**
 * THE AGENTS A ROOM TASK MAY GO TO (room-work.ts): the room's own card first,
 * then every other terminal card of the room's workspace that runs a known
 * agent harness. A plain shell is never one: a task's prompt pasted into it
 * would run as commands. A card of any other workspace is never one.
 */
export function roomWorkAgents(roomCard: string | null, nodes: readonly CanvasNode[], status: (cardId: string) => string, roomAgentName: string): WorkAgent[] {
  if (roomCard === null) return []
  const isAgent = (node: CanvasNode): boolean =>
    node.kind === 'terminal' && (node.id === roomCard || (harnessOfCommand(node.command) ?? harnessOfPreset(node.preset)) !== null)
  const own = nodes.find((node) => node.id === roomCard)
  const first: WorkAgent = { id: roomCard, name: own?.kind === 'terminal' ? own.name : roomAgentName, status: status(roomCard) }
  const others = nodes.filter((node) => node.id !== roomCard && isAgent(node)).map((node): WorkAgent => ({ id: node.id, name: node.name, status: status(node.id) }))
  return [first, ...others]
}

/** A hung registry call must not block a room or change what it knows when it finally returns. */
async function readState(load: (signal: AbortSignal) => Promise<RoomState | null>): Promise<RoomStateRead> {
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const unavailable = { unknown: 'unreachable' } as const
  const deadline = new Promise<RoomStateRead>((resolve) => {
    timer = setTimeout(() => {
      resolve(unavailable)
      abort.abort()
    }, ROOM_STATE_DEADLINE_MS)
    timer.unref?.()
  })
  const fetch = Promise.resolve().then(() => load(abort.signal)).then(
    (state): RoomStateRead => state === null ? { unknown: 'missing' } : { state },
    () => unavailable
  )
  try {
    return await Promise.race([fetch, deadline])
  } finally {
    clearTimeout(timer)
  }
}

export function createRoomHost(deps: RoomHostDeps): RoomDoor | null {
  const dir = deps.bootDir
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return null
  const files = fsBootDir(dir)
  const boot = parseBootFile(files.readBoot())
  if (boot === null) return null
  // The card the boot made, by id; before it is written down, the one card of the agent's name in the boot's own
  // workspace and nowhere else (a card of that name in another workspace is never the room's).
  const bootCard = (): string | null => {
    const state = files.readState()
    if (state?.cardId) return state.cardId
    return boot.agent && state?.workspaceId ? deps.cardNamed(boot.agent.name, state.workspaceId) : null
  }
  const targetFile = path.join(deps.cookrewDir, ROOM_DIR_NAME, ROOM_TARGET_FILE)
  // The newest shared workspace's card and folder, while that card exists; the boot's before any share.
  const target = (): { readonly cardId: string | null; readonly dir: string } =>
    roomTargetNow({ target: readRoomTarget(targetFile), cardExists: deps.cardExists, boot: { cardId: bootCard(), dir: boot.workspace.dir } })
  const cardId = (): string | null => target().cardId
  const owner = (): string | null => deps.account()?.username ?? null
  /*
   * THE ROW'S STATE, three ways (security review of 3cd47226): a state the
   * registry said; `missing`, a row read that says none (compatibility: a
   * registry or row from before rooms had one); `unreachable`, cookrew.dev did
   * not answer. A definite answer is kept 30 s; a definite state still counts
   * through an outage of up to 60 s on the read path. A member write requires
   * a fresh successful lookup (stateKnown with refresh); the owner and the room's own answers read `missing`
   * and `unreachable` as open, as they always have (stateNow).
   */
  let lastRead: { readonly read: RoomStateRead; readonly at: number } | null = null
  let stateHeld: { readonly value: RoomState; readonly at: number } | null = null
  let reading: Promise<RoomStateRead> | null = null
  /** Reads started so far; the one in flight, if any, is number `started`. */
  let started = 0
  /** The newest read that finished, whatever it said, and its number: a commit check may share it. */
  let lastFetch: { readonly read: RoomStateRead; readonly seq: number } | null = null
  const fetchState = (load: (signal: AbortSignal) => Promise<RoomState | null>): Promise<RoomStateRead> => {
    if (reading !== null) return reading
    started += 1
    const seq = started
    reading = readState(load).then((read) => {
      lastFetch = { read, seq }
      const at = Date.now()
      if ('state' in read) stateHeld = { value: read.state, at }
      if (!('unknown' in read) || read.unknown === 'missing') lastRead = { read, at }
      return read
    }).finally(() => { reading = null })
    return reading
  }
  const stateKnown = async (options?: StateReadOptions): Promise<RoomStateRead> => {
    const self = deps.account()
    const load = deps.stateOf
    if (self === null || load === undefined) return { unknown: self === null ? 'unreachable' : 'missing' }
    const fresh = options?.refresh === true
    if (!fresh && lastRead !== null && Date.now() - lastRead.at <= 30_000) return lastRead.read
    if (fresh) {
      // A read that started after the body arrived (its mark) answers for it, done or in flight (shared).
      // Without a mark, only a read started by this call does.
      const after = options?.after ?? started
      if (lastFetch !== null && lastFetch.seq > after) return lastFetch.read
      if (reading !== null && started > after) return reading
      // One begun before a commit check does not count for it: let it finish, then ask again.
      if (reading !== null) await reading
    }
    const read = await fetchState((signal) => load(self.deviceId, signal))
    if (!fresh && 'unknown' in read && read.unknown === 'unreachable' && stateHeld !== null && Date.now() - stateHeld.at <= 60_000) {
      return { state: stateHeld.value }
    }
    return read
  }
  const stateNow = async (): Promise<RoomState> => {
    const read = await stateKnown()
    return 'state' in read ? read.state : (stateHeld?.value ?? 'open')
  }
  const members = createRoomMembers({
    owner,
    guests: async (signal) => {
      const self = deps.account()
      return self === null ? null : deps.guestsOf(self.deviceId, signal)
    }
  })
  const service = createRoomService({
    log: createRoomLog({ file: path.join(deps.cookrewDir, ROOM_DIR_NAME, ROOM_CHAT_FILE) }),
    members,
    owner,
    state: stateNow,
    stateKnown,
    stateMark: () => started,
    about: () => {
      const card = cardId()
      return { name: boot.name, agentName: boot.agent?.name ?? 'agent', agentStatus: card === null ? 'starting' : deps.cardStatus(card), cardId: card }
    },
    ask: async (prompt, asker, options) => {
      const card = cardId()
      if (card === null) throw new Error('The room has no agent yet.')
      return deps.ask(card, prompt, asker, options)
    },
    diff: () => roomDiff(target().dir),
    // The room's work goes to the agents of the room's workspace, each asked the room's way (room-ask.ts).
    workAgents: () => {
      const card = cardId()
      const canvas = card === null ? null : (deps.cards?.canvasOf(card) ?? null)
      return roomWorkAgents(card, canvas?.nodes ?? [], deps.cardStatus, boot.agent?.name ?? 'agent')
    },
    askCard: (card, prompt, asker, options) => deps.ask(card, prompt, asker, options),
    // Collaboration: the owner's consent here, and the registry's word that this is a hosted sandbox. The boot file
    // saying "cloud" is necessary, never enough: without it, or without the registry's yes, it is never on.
    collab: createRoomCollab({
      file: path.join(deps.cookrewDir, ROOM_DIR_NAME, ROOM_COLLAB_FILE),
      hosted: async (signal) => {
        const order = boot.cloud
        if (order === undefined || deps.hostedOf === undefined) return 'not_hosted'
        return deps.hostedOf(signal, { orderId: order.orderId, account: order.account })
      }
    })
  })
  const gate = createGuestGate({ verify: deps.verifyGuest, self: deps.account })
  // The member's cards are the room agent's canvas, wherever the newest share put it. A browser's grants are kept
  // beside the room's chat and collaboration switch, and read again at every ask (room-grants.ts).
  const grants = createRoomGrants({ file: path.join(deps.cookrewDir, ROOM_DIR_NAME, ROOM_GRANTS_FILE) })
  const cards = deps.cards ? createRoomCards({ ...deps.cards, roomCard: cardId, cardStatus: deps.cardStatus, owner, grants }) : null
  // The room's workspace is its card's, read at each ask: a share moves the room to another (room-target.ts).
  const workspaceId = (): string | null => {
    const card = cardId()
    return card === null ? null : deps.workspaceOf?.(card) ?? null
  }
  return { service, gate, cards, workspaceId }
}
