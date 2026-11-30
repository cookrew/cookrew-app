import { useState } from 'react'
import type { RoomView } from '../../../shared/rooms'
import { RoomAvatar } from './RoomAvatars'
import { ownsRoom, ROOMS_COPY } from './rooms-transport'
import './rooms.css'

/**
 * WHO IS IN THE ROOM, AND WHAT THIS PERSON MAY DO ABOUT IT (redesign
 * 2026-11-30, §4). Everyone sees the members, the owner marked. The OWNER sees
 * MAKE OWNER and REMOVE on each other member, each asked again before it is
 * done, and a sentence that an owner hands the room over instead of leaving.
 * A MEMBER sees LEAVE ROOM. The SANDBOX'S ACCOUNT never leaves, owner or not
 * (the registry refuses it: the room lives on its sandbox), and is told to
 * end the sandbox instead. An ended room changes no more.
 */

export const MEMBERS_COPY = {
  head: 'In the room',
  owner: 'owner',
  member: 'member',
  you: 'you',
  makeOwner: 'MAKE OWNER',
  remove: 'REMOVE',
  leave: 'LEAVE ROOM',
  cancel: 'CANCEL',
  confirmOwner: (username: string): string => `@${username} will manage this room. You stay in it as a member.`,
  confirmRemove: (username: string): string => `Remove @${username}? They leave the room at once.`,
  confirmLeave: 'Leave this room? You can come back only if its owner invites you again.',
  ownerStays: 'You own this room, so you cannot leave it: hand the room over to a member with Make owner first, or end the sandbox.',
  sandboxStays: 'This is your sandbox’s room — end the sandbox instead of leaving.',
  ended: 'This sandbox has ended. Who was in the room is kept for the record.'
} as const

/** May this person leave: a member who is neither the room's owner nor the account its sandbox is on. */
export const mayLeave = (room: RoomView, me: string): boolean => room.owner !== me && room.account !== me

/** A leave's refusal as this person should read it: the sandbox's account is told why it cannot leave. */
export function leaveProblemOf(room: RoomView, me: string, why: string | null): string | null {
  if (why === ROOMS_COPY.owner_must_transfer && room.account === me && room.owner !== me) return MEMBERS_COPY.sandboxStays
  return why
}

export type Asked = { readonly kind: 'owner' | 'remove'; readonly username: string } | { readonly kind: 'leave' } | null

export function MembersPanel({ room, me, present = [], busy = false, problem = null, asking = null, onTransfer, onRemove, onLeave }: {
  room: RoomView
  me: string
  present?: readonly string[]
  busy?: boolean
  problem?: string | null
  /** The question already asked, when the panel opens on one (a test, a return to the room). */
  asking?: Asked
  onTransfer: (username: string) => void
  onRemove: (username: string) => void
  onLeave: () => void
}): React.JSX.Element {
  const [asked, setAsked] = useState<Asked>(asking)
  const owner = ownsRoom(room, me)
  const open = room.state === 'open'
  const confirm = (): void => {
    if (asked === null) return
    if (asked.kind === 'owner') onTransfer(asked.username)
    else if (asked.kind === 'remove') onRemove(asked.username)
    else onLeave()
    setAsked(null)
  }
  return (
    <section className="cr-rooms-members" aria-label={MEMBERS_COPY.head}>
      <b>{MEMBERS_COPY.head}</b>
      <ul>
        {room.members.map((member) => {
          const isOwner = member.username === room.owner
          return (
            <li key={member.username} className="cr-rooms-member" data-role={isOwner ? 'owner' : 'member'}>
              <RoomAvatar username={member.username} owner={isOwner} present={present.includes(member.username)} />
              <span className="cr-rooms-name">
                {member.username}
                {member.username === me && <small>{` (${MEMBERS_COPY.you})`}</small>}
              </span>
              <span className="cr-rooms-chip">{isOwner ? MEMBERS_COPY.owner : MEMBERS_COPY.member}</span>
              {owner && open && !isOwner && (
                <span className="cr-rooms-acts">
                  <button type="button" className="cr-rooms-btn" disabled={busy} onClick={() => setAsked({ kind: 'owner', username: member.username })}>
                    {MEMBERS_COPY.makeOwner}
                  </button>
                  <button type="button" className="cr-rooms-btn" disabled={busy} onClick={() => setAsked({ kind: 'remove', username: member.username })}>
                    {MEMBERS_COPY.remove}
                  </button>
                </span>
              )}
            </li>
          )
        })}
      </ul>
      {!open && <p className="cr-rooms-quiet">{MEMBERS_COPY.ended}</p>}
      {open && owner && <p className="cr-rooms-quiet">{MEMBERS_COPY.ownerStays}</p>}
      {open && !owner && room.account === me && <p className="cr-rooms-quiet">{MEMBERS_COPY.sandboxStays}</p>}
      {open && mayLeave(room, me) && (
        <button type="button" className="cr-rooms-btn" disabled={busy} onClick={() => setAsked({ kind: 'leave' })}>
          {MEMBERS_COPY.leave}
        </button>
      )}
      {asked && (
        <div className="cr-rooms-confirm" role="alertdialog" aria-label="Confirm">
          <p>{asked.kind === 'owner' ? MEMBERS_COPY.confirmOwner(asked.username) : asked.kind === 'remove' ? MEMBERS_COPY.confirmRemove(asked.username) : MEMBERS_COPY.confirmLeave}</p>
          <span className="cr-rooms-acts">
            <button type="button" className="cr-rooms-btn" disabled={busy} onClick={() => setAsked(null)}>
              {MEMBERS_COPY.cancel}
            </button>
            <button type="button" className="cr-rooms-btn solid" disabled={busy} onClick={confirm}>
              {asked.kind === 'owner' ? MEMBERS_COPY.makeOwner : asked.kind === 'remove' ? MEMBERS_COPY.remove : MEMBERS_COPY.leave}
            </button>
          </span>
        </div>
      )}
      {problem && (
        <p className="cr-rooms-problem" role="alert">
          {problem}
        </p>
      )}
    </section>
  )
}
