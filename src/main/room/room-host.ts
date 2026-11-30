import path from 'node:path'
import { readRoomTarget, ROOM_TARGET_FILE, roomTargetNow } from './room-target'
import { parseBootFile } from '../../shared/sandbox'
import type { RoomAuthor } from '../../shared/room'
import type { RoomState } from '../../shared/rooms'
import { fsBootDir } from '../sandbox-boot'
import type { V2GuestClaims } from '../v2-call-token'
import { createGuestGate } from './guest-gate'
import { roomDiff } from './room-diff'
import { createRoomLog, ROOM_CHAT_FILE, ROOM_DIR_NAME } from './room-log'
import { createRoomCards, type RoomCardsDeps } from './room-cards'
import { createRoomMembers } from './room-members'
import { createRoomService, type RoomStateRead } from './room-service'
import type { RoomDoor } from './routes'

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
  readonly guestsOf: (deviceId: string) => Promise<readonly string[] | null>
  /**
   * The room's state on the same row (`sandbox.roomState`): null when the row
   * was read and does not say (a registry or row from before the room had a
   * state); THROWS when the registry could not be read at all.
   */
  readonly stateOf?: (deviceId: string) => Promise<RoomState | null>
  /** The pass checked; 'unreachable' when cookrew.dev's keys could not be read to check it (guest-gate.ts). */
  readonly verifyGuest: (pass: string) => Promise<V2GuestClaims | null | 'unreachable'>
  /**
   * The ONE terminal card of this name in that workspace, when state.json does
   * not name the card yet; null when there is none, or more than one.
   */
  readonly cardNamed: (name: string, workspaceId: string) => string | null
  /** Ask that card, the phone's /ask way; its reply. */
  readonly ask: (cardId: string, prompt: string, asker: RoomAuthor) => Promise<string>
  /** How the card is doing (its turn phase), or 'offline'. */
  readonly cardStatus: (cardId: string) => string
  /** Is this a card of this machine still? A share's card that was closed gives the room back to the boot's. */
  readonly cardExists: (cardId: string) => boolean
  /** The canvas a member may use (room-cards.ts), around the room's card; absent: a member sees the agent alone. */
  readonly cards?: Omit<RoomCardsDeps, 'roomCard' | 'cardStatus' | 'now'>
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
   * through an outage of up to 60 s after it was read. A member acts only on a
   * state (stateKnown); the owner and the room's own answers read `missing`
   * and `unreachable` as open, as they always have (stateNow).
   */
  let lastRead: { readonly read: RoomStateRead; readonly at: number } | null = null
  let stateHeld: { readonly value: RoomState; readonly at: number } | null = null
  const stateKnown = async (): Promise<RoomStateRead> => {
    const self = deps.account()
    const at = Date.now()
    if (lastRead !== null && at - lastRead.at <= 30_000) return lastRead.read
    if (self === null || !deps.stateOf) return { unknown: self === null ? 'unreachable' : 'missing' }
    try {
      const value = await deps.stateOf(self.deviceId)
      const read: RoomStateRead = value === null ? { unknown: 'missing' } : { state: value }
      lastRead = { read, at }
      if (value !== null) stateHeld = { value, at }
      return read
    } catch {
      return stateHeld !== null && at - stateHeld.at <= 60_000 ? { state: stateHeld.value } : { unknown: 'unreachable' }
    }
  }
  const stateNow = async (): Promise<RoomState> => {
    const read = await stateKnown()
    return 'state' in read ? read.state : (stateHeld?.value ?? 'open')
  }
  const members = createRoomMembers({
    owner,
    guests: async () => {
      const self = deps.account()
      return self === null ? null : deps.guestsOf(self.deviceId)
    }
  })
  const service = createRoomService({
    log: createRoomLog({ file: path.join(deps.cookrewDir, ROOM_DIR_NAME, ROOM_CHAT_FILE) }),
    members,
    owner,
    state: stateNow,
    stateKnown,
    about: () => {
      const card = cardId()
      return { name: boot.name, agentName: boot.agent?.name ?? 'agent', agentStatus: card === null ? 'starting' : deps.cardStatus(card), cardId: card }
    },
    ask: async (prompt, asker) => {
      const card = cardId()
      if (card === null) throw new Error('The room has no agent yet.')
      return deps.ask(card, prompt, asker)
    },
    diff: () => roomDiff(target().dir)
  })
  const gate = createGuestGate({ verify: deps.verifyGuest, self: deps.account })
  // The member's cards are the room agent's canvas, wherever the newest share put it.
  const cards = deps.cards ? createRoomCards({ ...deps.cards, roomCard: cardId, cardStatus: deps.cardStatus }) : null
  return { service, gate, cards }
}
