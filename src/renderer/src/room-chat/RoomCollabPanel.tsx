import { useEffect, useState } from 'react'
import { chatErrorSentence, ROOM_CHAT_COPY, ROOM_COLLAB_ACK, type ChatError, type CollabNow } from '../../../shared/room-chat'
import type { CookrewApi } from '../api'

/**
 * ROOM COLLABORATION, THE OWNER'S SWITCH (owner, 2026-12-01), in the room's
 * sheet on the owner's own device. Off, it says every risk first and stays shut
 * until the owner confirms on a sandbox cookrew.dev verifies as hosted
 * (main/room/room-collab.ts decides; this only asks). On, it says what turning
 * it off can and cannot do.
 */

export type CollabApi = Pick<CookrewApi, 'chatCollab'>

export function RoomCollabPanel({ api, deviceId, initial }: { api: CollabApi; deviceId: string; initial?: CollabNow }): React.JSX.Element {
  const [now, setNow] = useState<CollabNow | null>(initial ?? null)
  const [understood, setUnderstood] = useState(false)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<ChatError | null>(null)

  useEffect(() => {
    if (initial !== undefined || api.chatCollab === undefined) return
    let live = true
    void api
      .chatCollab(deviceId)
      .then((answer) => {
        if (!live) return
        if (answer.ok) setNow(answer.value)
        else setSaid(answer.error)
      })
      .catch(() => live && setSaid('offline'))
    return () => {
      live = false
    }
  }, [api, deviceId, initial])

  const change = (on: boolean): void => {
    if (busy || api.chatCollab === undefined) return
    setBusy(true)
    setSaid(null)
    void api
      .chatCollab(deviceId, on, on ? ROOM_COLLAB_ACK : undefined)
      .then((answer) => {
        if (answer.ok) {
          setNow(answer.value)
          setUnderstood(false)
        } else setSaid(answer.error)
      })
      .catch(() => setSaid('offline'))
      .finally(() => setBusy(false))
  }

  const hosted = now?.hosted === 'verified'
  return (
    <section className="cr-room-collab" aria-label={ROOM_CHAT_COPY.collabTitle}>
      <div className="cr-ws-say quiet">{ROOM_CHAT_COPY.collabTitle}</div>
      {now === null ? (
        <p className="cr-ws-say quiet">Reading…</p>
      ) : now.on ? (
        <>
          <p className="cr-ws-say">{ROOM_CHAT_COPY.collabOn}</p>
          <p className="cr-ws-say refused">{ROOM_CHAT_COPY.collabRevoke}</p>
          <button type="button" className="cr-ws-cancel" disabled={busy} onClick={() => change(false)}>
            TURN OFF
          </button>
        </>
      ) : (
        <>
          <p className="cr-ws-say">{ROOM_CHAT_COPY.collabOff}</p>
          <ul className="cr-room-collab-warning">
            {ROOM_CHAT_COPY.collabWarning.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {!hosted && <p className="cr-ws-say refused">{ROOM_CHAT_COPY.collabNotHosted}</p>}
          <label className="cr-room-collab-confirm">
            <input type="checkbox" checked={understood} disabled={!hosted || busy} onChange={(e) => setUnderstood(e.target.checked)} />
            <span>{ROOM_CHAT_COPY.collabConfirm}</span>
          </label>
          <button type="button" className="cr-ws-cancel" disabled={!hosted || !understood || busy} onClick={() => change(true)}>
            TURN ON COLLABORATION
          </button>
        </>
      )}
      {said !== null && (
        <p className="cr-ws-say refused" role="status">
          {chatErrorSentence(said, '')}
        </p>
      )}
    </section>
  )
}
