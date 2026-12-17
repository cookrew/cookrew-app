import { createContext, useContext } from 'react'
import type { ChatError } from '../../../../shared/room-chat'
import type { RoomAction } from '../../../../shared/room-work'
import { roomWorkCopy, type RoomWorkCopy } from './room-work-copy'
import { decisionKey, type Decision, type RoomTaskView, type WorkMessage, type WorkRoom } from './room-work-model'
import type { SubmitOutcome, WorkActions } from './use-work-actions'

/** What every part of the room's work reads: the room, who is looking, the words, and where a press goes. */
export interface WorkScope {
  readonly room: WorkRoom
  readonly me: string | null
  readonly copy: RoomWorkCopy
  readonly actions: WorkActions
  readonly byId: ReadonlyMap<number, WorkMessage>
  /** Scroll to a message (or a task's card, by its anchor) in the feed, and focus it. */
  readonly jumpTo: (messageId: number) => void
  /** Open a task's artifact in the side view. */
  readonly openArtifact: (taskId: string) => void
}

const NOOP: WorkScope = {
  room: null as unknown as WorkRoom,
  me: null,
  copy: roomWorkCopy('en'),
  actions: { status: new Map(), submit: async () => null, forget: () => undefined },
  byId: new Map(),
  jumpTo: () => undefined,
  openArtifact: () => undefined
}

export const WorkScopeContext = createContext<WorkScope>(NOOP)
export const useWorkScope = (): WorkScope => useContext(WorkScopeContext)

/** Send one decision on one task's revision; the gate keeps it once. */
export function decide(scope: WorkScope, view: RoomTaskView, decision: Decision, text?: string): Promise<SubmitOutcome> {
  const { task } = view
  const words = text?.trim()
  return scope.actions.submit(decisionKey(task, decision), (requestId): RoomAction => ({
    kind: 'decide',
    requestId,
    taskId: task.id,
    revision: task.revision,
    decision,
    ...(words ? { text: words } : {})
  }))
}

/** Any decision on this task's revision in flight: every decision button waits. */
export function deciding(scope: WorkScope, view: RoomTaskView): boolean {
  const prefix = `decide:${view.task.id}:${view.task.revision}:`
  for (const [key, status] of scope.actions.status) if (key.startsWith(prefix) && status.kind === 'sending') return true
  return false
}

/** The refusal of this task's revision, if the last decision failed. */
export function decisionError(scope: WorkScope, view: RoomTaskView): ChatError | null {
  const prefix = `decide:${view.task.id}:${view.task.revision}:`
  for (const [key, status] of scope.actions.status) if (key.startsWith(prefix) && status.kind === 'failed') return status.error
  return null
}
