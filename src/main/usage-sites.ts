import type { AccountPairDoor } from './account-pair'
import type { RoomInviteChannel, RoomInviteHandler } from './room-invites-ipc'
import { countUsage } from './usage'
import type { UsageEvent } from '../shared/usage-events'

/**
 * The usage counts at the doors that are objects rather than functions in
 * index.ts: a wrapper that counts what went through and changes nothing else.
 * Only the outcome is looked at (ok or not), never what it carried.
 */

type Count = (event: UsageEvent) => void

const succeeded = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === true

/** A device's pairing: begun (a challenge or an answer came back), and done (admitted). */
export function countedPairDoor(door: AccountPairDoor, count: Count = countUsage): AccountPairDoor {
  return {
    offer: () => door.offer(),
    begin: async (input) => {
      const reply = await door.begin(input)
      if (reply.status < 400) count('pair_started')
      return reply
    },
    finish: async (input) => {
      const reply = await door.finish(input)
      if (succeeded(reply.body)) count('pair_done')
      return reply
    }
  }
}

/** A room's invite link made (room-invites:new, answered ok): the room was shared. */
export function countedRoomInvites(channel: RoomInviteChannel, handler: RoomInviteHandler, count: Count = countUsage): RoomInviteHandler {
  if (channel !== 'room-invites:new') return handler
  return async (...args) => {
    const answer = await handler(...args)
    if (succeeded(answer)) count('room_shared')
    return answer
  }
}
