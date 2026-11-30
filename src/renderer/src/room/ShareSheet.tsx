import { useLayoutEffect, useRef, useState } from 'react'
import { typedMembers, type RoomView } from '../../../shared/rooms'
import { ROOM_MEMBERS_MAX } from '../../../shared/rooms-answer'
import { NewSheet } from '../new-thing/NewSheet'
import { untilOf } from './room-here'
import { memberNames, ownsRoom, ROOMS_COPY } from './rooms-transport'
import './rooms.css'

/**
 * SHARE "<workspace>" (redesign 2026-11-30, §3 C), the New device sheet's
 * shell: one field of usernames, what they can and cannot do, when the room
 * ends, and INVITE. The OWNER'S ONLY: anybody else is shown the room instead
 * (RoomsSurface.tsx), and this draws nothing for them.
 *
 * INVITE sends the room's whole member list (PUT replaces it): the members it
 * has, and the names typed.
 */

export const SHARE_COPY = {
  title: (workspace: string): string => `Share “${workspace}”`,
  people: 'People (usernames, spaces or commas)',
  placeholder: '@mira @carol',
  canHead: 'They can',
  can: 'Chat · ask the agent to change this workspace · see changes',
  cannotHead: 'They cannot',
  cannot: 'Open your terminals, reach your other machines, or use your account',
  agentFiles: 'The agent works with the sandbox’s files, so only invite people you would show this workspace.',
  ends: (until: string): string => `The sandbox ends in ${until}; the room ends with it.`,
  endsWith: 'The room ends with the sandbox.',
  invite: 'INVITE',
  noRoom: 'Share a workspace into this sandbox first: its room opens with it.',
  ended: ROOMS_COPY.room_ended,
  already: 'They are in the room already.'
} as const

/** The member list INVITE sends: who is in it now, then the names typed, owner never. Null when it would hold more than 20. */
export function invitedList(room: RoomView, typed: string): string[] | null {
  const now = memberNames(room)
  const added = typedMembers(typed).filter((one) => one !== room.owner && !now.includes(one))
  const all = [...now, ...added]
  return all.length > ROOM_MEMBERS_MAX ? null : all
}

export function ShareSheetBody({ room, workspace, me, now, busy = false, problem = null, onInvite, onCancel }: {
  /** Null: the sandbox has no room yet. */
  room: RoomView | null
  workspace: string
  me: string
  now: number
  busy?: boolean
  problem?: string | null
  onInvite: (usernames: readonly string[]) => void
  onCancel: () => void
}): React.JSX.Element | null {
  const [typed, setTyped] = useState('')
  const [said, setSaid] = useState<string | null>(null)
  if (room !== null && !ownsRoom(room, me)) return null
  const added = room === null ? [] : typedMembers(typed).filter((one) => one !== room.owner && !memberNames(room).includes(one))
  const refusal = room === null ? SHARE_COPY.noRoom : room.state === 'ended' ? SHARE_COPY.ended : null
  const until = room ? untilOf(room.endsAt, now) : null
  const invite = (): void => {
    if (room === null || refusal !== null || busy) return
    if (added.length === 0) return setSaid(typedMembers(typed).length > 0 ? SHARE_COPY.already : null)
    const list = invitedList(room, typed)
    if (list === null) return setSaid(ROOMS_COPY.guest_full)
    setSaid(null)
    onInvite(list)
  }
  const title = SHARE_COPY.title(room?.workspace ?? workspace)
  return (
    <NewSheet
      title={title}
      head={<>SHARE “{room?.workspace ?? workspace}”</>}
      inDialog
      primary={SHARE_COPY.invite}
      fields={
        <label className="cr-rooms-field">
          <span>{SHARE_COPY.people}</span>
          <input
            className="cr-ws-input"
            type="text"
            value={typed}
            placeholder={SHARE_COPY.placeholder}
            aria-label={SHARE_COPY.people}
            disabled={busy || refusal !== null}
            onChange={(event) => {
              setTyped(event.target.value)
              setSaid(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) invite()
            }}
          />
        </label>
      }
      sources={[]}
      selected=""
      consequence={
        <dl className="cr-rooms-terms">
          <dt>{SHARE_COPY.canHead}</dt>
          <dd>{SHARE_COPY.can}</dd>
          <dt>{SHARE_COPY.cannotHead}</dt>
          <dd>{SHARE_COPY.cannot}</dd>
          <dd className="cr-rooms-quiet">{until ? SHARE_COPY.ends(until) : SHARE_COPY.endsWith}</dd>
          <dd className="cr-rooms-quiet">{SHARE_COPY.agentFiles}</dd>
        </dl>
      }
      problem={refusal ?? said ?? problem}
      disabled={refusal !== null || added.length === 0}
      busy={busy}
      onSelect={() => undefined}
      onCancel={onCancel}
      onPrimary={invite}
    />
  )
}

export default function ShareSheet(props: React.ComponentProps<typeof ShareSheetBody>): React.JSX.Element | null {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])
  if (props.room !== null && !ownsRoom(props.room, props.me)) return null
  return (
    <dialog
      ref={dialog}
      className="cr-new-device-dialog"
      aria-label={SHARE_COPY.title(props.room?.workspace ?? props.workspace)}
      onCancel={(event) => {
        event.preventDefault()
        if (!props.busy) props.onCancel()
      }}
    >
      <ShareSheetBody {...props} />
    </dialog>
  )
}
