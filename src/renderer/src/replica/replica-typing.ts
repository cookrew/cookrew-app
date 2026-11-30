/**
 * TYPING ON THE PHONE'S COPY, SENT AS ONE WHOLE VALUE PER FIELD (rintent kind 'input').
 *
 * The phone's own browser edits the copy's field natively; the Mac is told
 * what the field now holds, not which keys made it. A keystroke can come many
 * times a second, so each field sends at most once per REPLICA_TYPING_GAP_MS:
 * the first keystroke at once, the newest value held after it and sent when
 * the gap ends. Leaving the field, tapping, or pressing a key sends what is
 * held at once (flush), so the Mac always ends on the finger's final value and
 * gets it before the tap or the key that follows it.
 *
 * Per field it also keeps what both ends hold (`known`: the last value sent,
 * or the last the Mac's copy said), so a value the Mac itself put there is
 * never sent back, and the few values it sent last (`sentBefore`), so the Mac
 * echoing one of them is recognised as an echo (replica-capture.ts).
 */

export const REPLICA_TYPING_GAP_MS = 150
/** How many of a field's sent values are remembered to recognise their echo. */
const RECENT_SENT = 8

export interface TypingPumpDeps {
  now(): number
  later(run: () => void, ms: number): unknown
  cancelLater(handle: unknown): void
  /** Send one field's whole value; false when it could not go (it is then not taken as held by the Mac). */
  send(id: number, value: string): boolean
}

export interface TypingPump {
  /** The field `id` now holds `value` on the phone (an input event). */
  typed(id: number, value: string): void
  /** Send what is held at once: one field's, or every field's. */
  flush(id?: number): void
  /** Both ends now hold `value` in field `id` (the Mac's own change, or a choice sent). */
  agree(id: number, value: string): void
  known(id: number): string | undefined
  /** Did this phone send `value` for field `id` lately? */
  sentBefore(id: number, value: string): boolean
  /** Held values are dropped, not sent: their document is gone. */
  dispose(): void
}

interface FieldState {
  readonly lastSentAt: number
  readonly pending: string | null
  readonly timer: unknown
  readonly known: string | undefined
  readonly recent: readonly string[]
}

const FRESH: FieldState = { lastSentAt: Number.NEGATIVE_INFINITY, pending: null, timer: null, known: undefined, recent: [] }

export function createTypingPump(deps: TypingPumpDeps): TypingPump {
  let fields = new Map<number, FieldState>()
  let disposed = false

  const stateOf = (id: number): FieldState => fields.get(id) ?? FRESH
  const put = (id: number, next: FieldState): void => {
    fields = new Map(fields).set(id, next)
  }

  const sendNow = (id: number): void => {
    const field = stateOf(id)
    if (field.timer !== null) deps.cancelLater(field.timer)
    const value = field.pending
    const settled: FieldState = { ...field, pending: null, timer: null }
    if (disposed || value === null || value === field.known) return put(id, settled)
    if (!deps.send(id, value)) return put(id, settled)
    put(id, { ...settled, lastSentAt: deps.now(), known: value, recent: [...field.recent, value].slice(-RECENT_SENT) })
  }

  return {
    typed: (id, value) => {
      if (disposed) return
      const field = { ...stateOf(id), pending: value }
      put(id, field)
      if (field.timer !== null) return
      const wait = field.lastSentAt + REPLICA_TYPING_GAP_MS - deps.now()
      if (wait <= 0) return sendNow(id)
      put(id, { ...field, timer: deps.later(() => sendNow(id), wait) })
    },
    flush: (id) => {
      const ids = id === undefined ? [...fields.keys()] : [id]
      for (const one of ids) if (stateOf(one).pending !== null) sendNow(one)
    },
    agree: (id, value) => put(id, { ...stateOf(id), known: value }),
    known: (id) => stateOf(id).known,
    sentBefore: (id, value) => stateOf(id).recent.includes(value),
    dispose: () => {
      disposed = true
      for (const field of fields.values()) if (field.timer !== null) deps.cancelLater(field.timer)
      fields = new Map()
    }
  }
}
