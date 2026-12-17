export const ROOM_WORK_TEXT_MAX = 4_000
export const ROOM_WORK_SOURCES_MAX = 12
export const ROOM_WORK_VERSION_MAX = 12
export const ROOM_WORK_RESULT_MAX = 24_000

export type RoomDecision = 'answer' | 'accept' | 'revise' | 'stop' | 'retry'

export type RoomAction =
  | { readonly kind: 'record'; readonly text: string; readonly replyTo?: number }
  | { readonly kind: 'start'; readonly requestId: string; readonly sourceIds: readonly number[]; readonly agentId: string; readonly instruction: string; readonly expected: string }
  | { readonly kind: 'decide'; readonly requestId: string; readonly taskId: string; readonly revision: number; readonly decision: RoomDecision; readonly text?: string }

export interface RoomWorkAgent {
  readonly id: string
  readonly name: string
  readonly status: string
}

export type RoomTaskState = 'queued' | 'running' | 'waiting_input' | 'waiting_review' | 'done' | 'failed' | 'cancelled'

export interface RoomTaskVersion {
  readonly number: number
  readonly text: string
  readonly at: number
}

export interface RoomTask {
  readonly id: string
  readonly revision: number
  readonly state: RoomTaskState
  readonly sourceIds: readonly number[]
  readonly agentId: string
  readonly agentName: string
  readonly requestedBy: string
  readonly instruction: string
  readonly expected: string
  readonly versions: readonly RoomTaskVersion[]
  readonly question?: { readonly text: string; readonly options: readonly string[] }
  readonly resolution?: { readonly by: string; readonly decision: RoomDecision; readonly at: number }
  readonly error?: string
}

const decisions: ReadonlySet<unknown> = new Set<RoomDecision>(['answer', 'accept', 'revise', 'stop', 'retry'])
const states: ReadonlySet<unknown> = new Set<RoomTaskState>(['queued', 'running', 'waiting_input', 'waiting_review', 'done', 'failed', 'cancelled'])
const idPattern = /^[A-Za-z0-9_-]{1,128}$/
const requestPattern = /^[A-Za-z0-9_-]{16,128}$/
const row = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const id = (value: unknown): value is string => typeof value === 'string' && idPattern.test(value)
const requestId = (value: unknown): value is string => typeof value === 'string' && requestPattern.test(value)
export const roomMessageId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const at = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const text = (value: unknown, max = ROOM_WORK_TEXT_MAX): value is string => typeof value === 'string' && value.length <= max
const line = (value: unknown, max = ROOM_WORK_TEXT_MAX): value is string => text(value, max) && value.trim().length > 0
const sourceIds = (value: unknown): value is number[] => Array.isArray(value) && value.length > 0 && value.length <= ROOM_WORK_SOURCES_MAX && value.every(roomMessageId) && new Set(value).size === value.length

export function parseRoomAction(raw: unknown): RoomAction | null {
  if (!row(raw)) return null
  if (raw.kind === 'record' && line(raw.text) && (raw.replyTo === undefined || roomMessageId(raw.replyTo))) {
    return { kind: 'record', text: raw.text.trim(), ...(raw.replyTo === undefined ? {} : { replyTo: raw.replyTo }) }
  }
  if (!requestId(raw.requestId)) return null
  const expected = raw.expected ?? ''
  if (raw.kind === 'start' && sourceIds(raw.sourceIds) && id(raw.agentId) && text(raw.instruction) && text(expected, 256)) {
    return { kind: 'start', requestId: raw.requestId, sourceIds: [...raw.sourceIds], agentId: raw.agentId, instruction: raw.instruction.trim(), expected: expected.trim() }
  }
  if (raw.kind !== 'decide' || !id(raw.taskId) || !roomMessageId(raw.revision) || !decisions.has(raw.decision)) return null
  const decision = raw.decision as RoomDecision
  if ((decision === 'answer' || decision === 'revise') && !line(raw.text)) return null
  if (raw.text !== undefined && !text(raw.text)) return null
  return { kind: 'decide', requestId: raw.requestId, taskId: raw.taskId, revision: raw.revision, decision, ...(raw.text === undefined ? {} : { text: raw.text.trim() }) }
}

export function roomWorkAgentsOf(raw: unknown): RoomWorkAgent[] | undefined {
  if (!Array.isArray(raw) || raw.length > 200) return undefined
  return raw.flatMap((agent): RoomWorkAgent[] => row(agent) && id(agent.id) && line(agent.name, 256) && line(agent.status, 64)
    ? [{ id: agent.id, name: agent.name, status: agent.status }] : [])
}

function versionOf(raw: unknown): RoomTaskVersion | null {
  return row(raw) && roomMessageId(raw.number) && line(raw.text, ROOM_WORK_RESULT_MAX) && at(raw.at)
    ? { number: raw.number, text: raw.text, at: raw.at } : null
}

export function parseRoomTask(raw: unknown): RoomTask | null {
  if (!row(raw) || !id(raw.id) || !roomMessageId(raw.revision) || !states.has(raw.state) || !sourceIds(raw.sourceIds)) return null
  if (!id(raw.agentId) || !line(raw.agentName, 256) || !line(raw.requestedBy, 64) || !text(raw.instruction) || !text(raw.expected, 256)) return null
  if (!Array.isArray(raw.versions) || raw.versions.length > ROOM_WORK_VERSION_MAX) return null
  const versions = raw.versions.map(versionOf)
  if (versions.some((version) => version === null)) return null
  const question = raw.question
  if (question !== undefined && (!row(question) || !line(question.text) || !Array.isArray(question.options)
    || question.options.length > 8 || !question.options.every((option) => line(option, 256)))) return null
  const resolution = raw.resolution
  if (resolution !== undefined && (!row(resolution) || !line(resolution.by, 64) || !decisions.has(resolution.decision) || !at(resolution.at))) return null
  if (raw.error !== undefined && !line(raw.error)) return null
  return {
    id: raw.id, revision: raw.revision, state: raw.state as RoomTaskState, sourceIds: raw.sourceIds,
    agentId: raw.agentId, agentName: raw.agentName, requestedBy: raw.requestedBy, instruction: raw.instruction, expected: raw.expected,
    versions: versions as RoomTaskVersion[],
    ...(question === undefined ? {} : { question: question as RoomTask['question'] }),
    ...(resolution === undefined ? {} : { resolution: resolution as RoomTask['resolution'] }),
    ...(raw.error === undefined ? {} : { error: raw.error })
  }
}
