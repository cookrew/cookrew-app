import { useCallback, useRef, useState } from 'react'
import type { RoomMessage } from '../../../../shared/room'
import type { ChatAnswer, ChatError } from '../../../../shared/room-chat'
import type { RoomAction } from '../../../../shared/room-work'
import { createSubmitGate, type SubmitGate } from './room-work-model'

/** The one call the room's work makes (CookrewApi.chatAction, optional on older pages). */
export interface WorkActionApi {
  readonly chatAction?: (deviceId: string | null, action: RoomAction) => Promise<ChatAnswer<RoomMessage>>
}

export type SubmitStatus = { readonly kind: 'sending' } | { readonly kind: 'failed'; readonly error: ChatError }

/** What a press got: the sandbox's receipt, a refusal, or nothing (a press while one flies). */
export type SubmitOutcome = ChatAnswer<RoomMessage> | null

/**
 * One submission, sent once: the gate gives the key's request id (the same on a
 * retry) or refuses a second press in flight; the receipt is heard into the
 * room at once, before the stream brings it.
 */
export async function submitAction(
  api: WorkActionApi,
  deviceId: string | null,
  gate: SubmitGate,
  key: string,
  build: (requestId: string) => RoomAction,
  heard: (message: RoomMessage) => void
): Promise<SubmitOutcome> {
  const requestId = gate.begin(key)
  if (requestId === null) return null
  const call = api.chatAction?.(deviceId, build(requestId))
  const answer: ChatAnswer<RoomMessage> = call === undefined ? { ok: false, error: 'failed' } : await call.catch((): ChatAnswer<RoomMessage> => ({ ok: false, error: 'offline' }))
  gate.end(key, answer.ok)
  if (answer.ok) heard(answer.value)
  return answer
}

export interface WorkActions {
  readonly status: ReadonlyMap<string, SubmitStatus>
  readonly submit: (key: string, build: (requestId: string) => RoomAction) => Promise<SubmitOutcome>
  readonly forget: (key: string) => void
}

export function useWorkActions(api: WorkActionApi, deviceId: string | null, heard: (message: RoomMessage) => void): WorkActions {
  const gate = useRef<SubmitGate>(createSubmitGate()).current
  const [status, setStatus] = useState<ReadonlyMap<string, SubmitStatus>>(new Map())
  const put = useCallback((key: string, next: SubmitStatus | null) => {
    setStatus((now) => {
      const copy = new Map(now)
      if (next === null) copy.delete(key)
      else copy.set(key, next)
      return copy
    })
  }, [])
  const submit = useCallback(
    async (key: string, build: (requestId: string) => RoomAction): Promise<SubmitOutcome> => {
      if (gate.flying(key)) return null
      put(key, { kind: 'sending' })
      const answer = await submitAction(api, deviceId, gate, key, build, heard)
      if (answer !== null) put(key, answer.ok ? null : { kind: 'failed', error: answer.error })
      return answer
    },
    [api, deviceId, gate, heard, put]
  )
  const forget = useCallback((key: string) => put(key, null), [put])
  return { status, submit, forget }
}
