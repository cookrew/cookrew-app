/**
 * THE CALLS THE POOL MAKES ON ANOTHER MACHINE OF THE ACCOUNT (shared/fleet-schedule.ts), and nothing
 * else. The other machine is entered with the key this one holds for it (machine-keys.ts), and there
 * that key is an owner's pairing: so what may leave is settled HERE, once, before anything does
 * (index.ts · scheduleMachineCall asks scheduleCall). No route comes from what a person typed: each
 * is built below from an id checked against ID.
 *
 *   read     its agents and its load are read by main's own reader (index.ts · readAccountMachine)
 *   route    GET  api/route?route=2            the models its gateway lists, and its default
 *   make     POST api/terminals                a new agent in the workspace it shows, with its first prompt
 *            GET  api/terminal/<id>/route      the route that agent really got
 *   ask      POST api/agents/<id>/dispatch     words to one of its agents; answers a dispatch id
 *            GET  api/dispatches/<id>          how that dispatch stands
 *            GET  api/terminal/<id>/turns?…    the one turn that answered it
 *
 * Every one of these is a route that machine already serves its owner's phone (mobile-api.ts), so a
 * machine on an older version takes them too.
 */

export type ScheduleMethod = 'GET' | 'POST'

/** One call's answer: status 0 is "nothing answered" (no key for it yet, offline, the relay down). */
export interface CallAnswer {
  readonly status: number
  readonly body: unknown
}

export type RemoteCall = (machineId: string, method: ScheduleMethod, route: string, body?: Record<string, unknown>) => Promise<CallAnswer>

const ID = '[A-Za-z0-9_-]{1,128}'
const ID_RE = new RegExp(`^${ID}$`)
export const ROUTE_STATE = 'api/route?route=2'

const ALLOWED: readonly { method: ScheduleMethod; pattern: RegExp }[] = [
  { method: 'GET', pattern: /^api\/route\?route=2$/ },
  { method: 'POST', pattern: /^api\/terminals$/ },
  { method: 'GET', pattern: new RegExp(`^api/terminal/${ID}/route$`) },
  { method: 'POST', pattern: new RegExp(`^api/agents/${ID}/dispatch$`) },
  { method: 'GET', pattern: new RegExp(`^api/dispatches/${ID}$`) },
  { method: 'GET', pattern: new RegExp(`^api/terminal/${ID}/turns\\?aroundIndex=\\d{1,9}&limit=1$`) }
]

/** Is this a call the pool may make on another machine? */
export function scheduleCall(method: unknown, route: unknown): boolean {
  return typeof route === 'string' && route.length <= 300 && ALLOWED.some((one) => one.method === method && one.pattern.test(route))
}

const isRow = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const errorOf = (answer: CallAnswer): string | null => (isRow(answer.body) && typeof answer.body.error === 'string' ? answer.body.error.slice(0, 300) : null)

/** Why a call got no usable answer, in a sentence's tail. */
function refusal(answer: CallAnswer): string {
  if (answer.status === 0) return 'it did not answer (offline, or this machine holds no key for it yet: try again in a moment)'
  if (answer.status === 401) return 'it no longer takes this machine’s key (try again in a moment: a new one is asked for)'
  return errorOf(answer) ?? `it answered ${answer.status}`
}

function checked(id: string): string {
  if (!ID_RE.test(id)) throw new Error('That is not an id.')
  return id
}

/** The models a machine's gateway lists and its default route. */
export interface RemoteCatalog {
  readonly models: readonly string[]
  readonly defaultModel: string | null
}

/**
 * A machine's route state cut to its model ids and its default. Null when it is not one, and when the
 * machine WITHHELD its providers (route/http-view.ts: every caller that is not its owner on a sealed
 * session gets an empty list): an empty list it would not fill is not "it serves no models".
 */
export function parseCatalog(raw: unknown): RemoteCatalog | null {
  if (!isRow(raw) || !Array.isArray(raw.models)) return null
  if (isRow(raw.withheld) && raw.withheld.providerData === true) return null
  const models = raw.models.flatMap((model) => (isRow(model) && typeof model.id === 'string' ? [model.id] : []))
  return { models, defaultModel: typeof raw.defaultModel === 'string' && raw.defaultModel !== '' ? raw.defaultModel : null }
}

export async function catalogOf(call: RemoteCall, machineId: string): Promise<RemoteCatalog | null> {
  const answer = await call(machineId, 'GET', ROUTE_STATE)
  return answer.status === 200 ? parseCatalog(answer.body) : null
}

export interface NewRemoteAgent {
  readonly name: string
  readonly preset: string
  /** Its first prompt, typed there once its harness is ready; absent for none. */
  readonly prompt?: string
  /** `name` is a stand-in read off the prompt: that machine names it properly. */
  readonly autoName: boolean
  /** The route it starts on, a model id of that machine's own gateway; absent for that machine's default. */
  readonly route?: string
}

/** A new agent on that machine. Throws a sentence when it was not made. */
export async function makeAgent(call: RemoteCall, machineId: string, machineName: string, agent: NewRemoteAgent): Promise<{ id: string; name: string }> {
  const body: Record<string, unknown> = { name: agent.name, preset: agent.preset, autoName: agent.autoName }
  if (agent.prompt !== undefined) body.prompt = agent.prompt
  if (agent.route !== undefined) body.tune = { model: agent.route }
  const answer = await call(machineId, 'POST', 'api/terminals', body)
  if (answer.status !== 200 || !isRow(answer.body) || typeof answer.body.id !== 'string' || !ID_RE.test(answer.body.id)) {
    throw new Error(`No agent was made on ${machineName}: ${refusal(answer)}.`)
  }
  return { id: answer.body.id, name: typeof answer.body.name === 'string' ? answer.body.name : agent.name }
}

/** The route a card there really has; null when it could not be read. */
export async function cardRouteOf(call: RemoteCall, machineId: string, agentId: string): Promise<string | null> {
  const answer = await call(machineId, 'GET', `api/terminal/${checked(agentId)}/route`)
  return answer.status === 200 && isRow(answer.body) && typeof answer.body.route === 'string' ? answer.body.route : null
}

/** Words to one of that machine's agents: its dispatch id. Throws a sentence when they were not taken. */
export async function dispatchTo(call: RemoteCall, machineId: string, target: { id: string; name: string; machineName: string }, text: string): Promise<string> {
  const answer = await call(machineId, 'POST', `api/agents/${checked(target.id)}/dispatch`, { text })
  const dispatchId = isRow(answer.body) && typeof answer.body.dispatchId === 'string' && ID_RE.test(answer.body.dispatchId) ? answer.body.dispatchId : null
  if (answer.status !== 202 || dispatchId === null) {
    throw new Error(`"${target.name}" on ${target.machineName} did not take it: ${refusal(answer)}. Nothing was sent.`)
  }
  return dispatchId
}

/** How a dispatch on another machine stands. `unknown`: it could not be asked just now. */
export interface RemoteDispatch {
  readonly state: 'submitted' | 'running' | 'queued' | 'done' | 'failed' | 'interrupted' | 'unknown'
  readonly agentName: string | null
  readonly turnIndex: number | null
  readonly error: string | null
}

const STATES: readonly RemoteDispatch['state'][] = ['submitted', 'running', 'queued', 'done', 'failed', 'interrupted']
export const ENDED: readonly RemoteDispatch['state'][] = ['done', 'failed', 'interrupted']

export async function dispatchOf(call: RemoteCall, machineId: string, dispatchId: string): Promise<RemoteDispatch> {
  const answer = await call(machineId, 'GET', `api/dispatches/${checked(dispatchId)}`)
  if (answer.status === 404) return { state: 'failed', agentName: null, turnIndex: null, error: 'that machine no longer knows this dispatch (it restarted, or the dispatch is too old)' }
  if (answer.status !== 200 || !isRow(answer.body)) return { state: 'unknown', agentName: null, turnIndex: null, error: refusal(answer) }
  const { state, agentName, turnIndex, error } = answer.body
  return {
    state: STATES.includes(state as RemoteDispatch['state']) ? (state as RemoteDispatch['state']) : 'unknown',
    agentName: typeof agentName === 'string' ? agentName : null,
    turnIndex: typeof turnIndex === 'number' && Number.isInteger(turnIndex) && turnIndex >= 0 ? turnIndex : null,
    error: typeof error === 'string' ? error.slice(0, 300) : null
  }
}

/** The reply of one turn of an agent there; null when it could not be read. */
export async function replyOf(call: RemoteCall, machineId: string, agentId: string, turnIndex: number): Promise<string | null> {
  const answer = await call(machineId, 'GET', `api/terminal/${checked(agentId)}/turns?aroundIndex=${turnIndex}&limit=1`)
  if (answer.status !== 200 || !isRow(answer.body) || !Array.isArray(answer.body.turns)) return null
  const turn = answer.body.turns.find((one) => isRow(one) && one.index === turnIndex)
  return isRow(turn) && typeof turn.reply === 'string' ? turn.reply : null
}
