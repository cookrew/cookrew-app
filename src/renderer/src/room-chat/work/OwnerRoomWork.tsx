import { useEffect, useRef, useState } from 'react'
import { cookrew } from '../../api'
import type { CardRoom } from '../card-room'
import { roomChatStore } from '../card-room'
import { SheetPortal } from '../sheet-portal'
import { roomWorkCopy } from './room-work-copy'
import { mayDecide, roomWorkOn, tasksOf, waitingOf, type WorkMessage } from './room-work-model'
import { RoomWorkView } from './RoomWorkView'
import type { WorkActionApi } from './use-work-actions'

/**
 * THE OWNER'S WAY INTO THE SHARED ROOM, from the shared card's head
 * (CardRoomTools.tsx): the same room the members see (RoomWorkView.tsx), over
 * the window, with the owner's draft, selection and place kept while it is
 * closed. The press shows what waits for the owner apart from everything else.
 * Drawn only where the sandbox names its working agents and the page can act.
 */
export function OwnerRoomWork({ cardRoom, api = cookrew() as WorkActionApi }: { cardRoom: CardRoom; api?: WorkActionApi }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const { room, messages, key } = cardRoom
  useEffect(() => {
    if (!open) return undefined
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  // Closing gives the focus back to the press that opened it (never on first draw).
  const wasOpen = useRef(false)
  useEffect(() => {
    if (wasOpen.current && !open) opener.current?.focus({ preventScroll: true })
    wasOpen.current = open
  }, [open])
  if (!roomWorkOn(room, api)) return null
  const copy = roomWorkCopy()
  const me = room.role === 'owner' ? room.owner : null
  const waiting = waitingOf(tasksOf(messages as readonly WorkMessage[])).filter((view) => mayDecide(room, view.task, me)).length
  return (
    <>
      <button
        ref={opener}
        type="button"
        className="cr-look-toggle cr-look-corner gp-owner-entry"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${copy.artifacts} · ${copy.agents}`}
        onClick={() => setOpen(true)}>
        <span aria-hidden="true">✦ </span>
        {copy.agents}
        {waiting > 0 && (
          <b className="gp-owner-waiting" aria-label={`${copy.waiting} ${waiting}`}>
            {waiting}
          </b>
        )}
      </button>
      {open && (
        <SheetPortal>
          <div className="gp-owner-layer" role="dialog" aria-modal="true" aria-label={room.workspace}>
            <div className="gp-owner-sheet">
              <header className="gp-owner-head">
                <b>{room.workspace}</b>
                <button type="button" className="gp-btn gp-btn-icon" aria-label={copy.close} onClick={() => setOpen(false)}>
                  ×
                </button>
              </header>
              <RoomWorkView
                room={room}
                messages={messages}
                api={api}
                deviceId={cardRoom.deviceId}
                roomKey={key}
                me={me}
                heard={(message) => roomChatStore.heard(key, message)}
                stopped={cardRoom.error}
                closed={room.state === 'ended'}
              />
            </div>
          </div>
        </SheetPortal>
      )}
    </>
  )
}
