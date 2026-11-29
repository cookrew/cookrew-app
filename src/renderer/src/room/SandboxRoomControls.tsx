import { useEffect, useMemo, useState } from 'react'
import type { CookrewApi } from '../api'
import { RoomView } from './RoomView'
import { ownerTransport } from './room-transport'
import './room.css'

/**
 * A SANDBOX'S ROOM, FROM ITS OWNER'S ROW (S6, SandboxesSection.tsx): Guests
 * opens the list of usernames let in (saved whole at the registry; names
 * nobody holds are said back), Open room opens the room through the machine
 * call path.
 */

export const GUESTS_COPY = {
  guests: 'Guests',
  openRoom: 'Open room',
  save: 'Save guests',
  saving: 'Saving…',
  cancel: 'Cancel',
  field: 'Usernames, separated by spaces or commas',
  loading: 'Reading the guests…',
  unknown: (names: readonly string[]): string => `Nobody on cookrew.dev is called ${names.map((one) => `@${one}`).join(', ')}.`,
  full: 'This sandbox has as many guests as it can take.',
  notHost: 'Only the computer that made this sandbox, or its account, can set its guests.',
  failed: 'The guests could not be saved. Try again.'
} as const

export type GuestsApi = Pick<CookrewApi, 'sandboxGuests' | 'sandboxSetGuests' | 'callMachine'>

/** What the registry's refusal means to the owner. */
export function guestsProblem(answer: { ok: false; error?: string; reason?: string; unknown?: readonly string[]; message?: string }): string {
  if (answer.error === 'unknown_user' && answer.unknown && answer.unknown.length > 0) return GUESTS_COPY.unknown(answer.unknown)
  if (answer.error === 'guest_full') return GUESTS_COPY.full
  if (answer.error === 'not_sandbox_host') return GUESTS_COPY.notHost
  return answer.message ?? GUESTS_COPY.failed
}

function GuestsEditor({ api, deviceId, onDone }: { api: GuestsApi; deviceId: string; onDone: () => void }): React.JSX.Element {
  const [typed, setTyped] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    const read = api.sandboxGuests ? api.sandboxGuests(deviceId) : Promise.resolve(null)
    void read.then(
      (answer) => !cancelled && setTyped(answer && answer.ok ? answer.guests.join(' ') : ''),
      () => !cancelled && setTyped('')
    )
    return () => {
      cancelled = true
    }
  }, [api, deviceId])
  const save = async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    const answer = await api.sandboxSetGuests?.(deviceId, typed ?? '').catch(() => null)
    setBusy(false)
    if (answer && answer.ok) return onDone()
    setProblem(answer ? guestsProblem(answer as Parameters<typeof guestsProblem>[0]) : GUESTS_COPY.failed)
  }
  if (typed === null) return <small>{GUESTS_COPY.loading}</small>
  return (
    <div className="cr-room-guests">
      <input type="text" value={typed} placeholder={GUESTS_COPY.field} aria-label={GUESTS_COPY.field} onChange={(e) => setTyped(e.target.value)} />
      <span>
        <button type="button" className="cr-routing-btn primary" disabled={busy} onClick={() => void save()}>
          {busy ? GUESTS_COPY.saving : GUESTS_COPY.save}
        </button>{' '}
        <button type="button" className="cr-routing-btn" disabled={busy} onClick={onDone}>
          {GUESTS_COPY.cancel}
        </button>
      </span>
      {problem && (
        <small className="cr-routing-bad" role="alert">
          {problem}
        </small>
      )}
    </div>
  )
}

export function SandboxRoomControls({ api, deviceId, name }: { api: GuestsApi; deviceId: string; name: string }): React.JSX.Element | null {
  const [editing, setEditing] = useState(false)
  const [open, setOpen] = useState(false)
  const transport = useMemo(() => (open ? ownerTransport(api, deviceId) : null), [api, deviceId, open])
  if (typeof api.callMachine !== 'function' && typeof api.sandboxGuests !== 'function') return null
  return (
    <>
      <span>
        {typeof api.sandboxGuests === 'function' && (
          <button type="button" className="cr-routing-btn" onClick={() => setEditing((now) => !now)}>
            {GUESTS_COPY.guests}
          </button>
        )}{' '}
        {typeof api.callMachine === 'function' && (
          <button type="button" className="cr-routing-btn" onClick={() => setOpen(true)}>
            {GUESTS_COPY.openRoom}
          </button>
        )}
      </span>
      {editing && <GuestsEditor api={api} deviceId={deviceId} onDone={() => setEditing(false)} />}
      {open && transport && <RoomView title={name} transport={transport} onClose={() => setOpen(false)} />}
    </>
  )
}
