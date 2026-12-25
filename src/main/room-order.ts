import type { CliRequest } from '../shared/model'
import type { ProviderOffer, SandboxOrder } from '../shared/cloud'
import type { CloudSandboxes } from './cloud/sandboxes'
import { FIRST_TASK_MAX } from '../shared/cloud-sandboxes'

/**
 * `cookrew room`: AN AGENT STARTS A SHARED ROOM FOR ITS PERSON (owner 12-26).
 *
 * A table an agent hosts on a person's own computer seats that person alone;
 * friends reach only a table in a shared sandbox room. A person who says "invite
 * everybody" on their own computer got a table nobody else could join, and was
 * told to make a room and say it again. So the agent may start the room: one
 * free cloud sandbox of the person's account, the same order the app's New
 * device makes, with the task its agent starts on.
 *
 * What stays the person's: who is let in. Nothing here invites anybody: a guest
 * can ask the room's agent to run things, and that is given by a person, in
 * Share. What an agent can do here is bounded by the registry (one live sandbox
 * of the free offer at a time, 24 hours each) and by this: one live room, never
 * from a sandbox, never from a served workspace, and one try on this machine in
 * ten minutes, counted before the registry is asked (a refused try uses the
 * account's hourly orders as well). A room that is closing still counts as up.
 */
export interface RoomOrderDeps {
  readonly sandboxes: CloudSandboxes
  /** This device is itself a sandbox: it starts none (the registry refuses it too). */
  readonly inSandbox: () => boolean
  readonly now?: () => number
}

export interface RoomCaller {
  /** The calling card, or null for the owner at a terminal. */
  readonly cardId: string | null
}

const LIVE: ReadonlySet<SandboxOrder['state']> = new Set(['queued', 'starting', 'joined', 'ready'])
/** The registry counts a closing room as live for a few minutes: an order then is refused. */
const UP: ReadonlySet<SandboxOrder['state']> = new Set([...LIVE, 'ending'])
/** A name a suggested command line can carry: letters, digits, spaces, . _ -, and no placement word. */
const SAFE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,59}$/u
const PLACEMENT_WORDS: ReadonlySet<string> = new Set(['auto', 'here', 'sandbox'])
export const nameFitsACommand = (name: string): boolean => SAFE_NAME.test(name) && !PLACEMENT_WORDS.has(name.toLowerCase())
const handTo = (name: string): string =>
  nameFitsACommand(name) ? `cookrew recruit --on "${name}" --prompt "…"` : 'its name cannot go in a command: tell the person to give it the task in the app'
const ORDER_EVERY_MS = 10 * 60_000
const USAGE = 'usage: cookrew room | cookrew room new ["Name"] [--prompt "the task its agent starts on"]'

const stateWords = (order: SandboxOrder): string =>
  order.state === 'ready' ? 'ready' : order.state === 'queued' ? 'waiting for a free slot' : order.state === 'failed' ? `failed${order.error ? `: ${order.error}` : ''}` : 'starting'

const hours = (ms: number): string => `${Math.max(1, Math.round(ms / 3_600_000))} h`

/** The offer an order goes to: the official one that has a free sandbox, else any that has. */
export function offerFor(offers: readonly ProviderOffer[]): ProviderOffer | null {
  const open = offers.filter((o) => o.online && o.sandboxes !== null && o.sandboxes.free > 0)
  return open.find((o) => o.official) ?? open[0] ?? null
}

export function createRoomOrders(deps: RoomOrderDeps): { cmd(request: CliRequest, caller: RoomCaller): Promise<string> } {
  const now = deps.now ?? Date.now
  let last: number | null = null

  const list = async (): Promise<string> => {
    const orders = await deps.sandboxes.orders()
    if (!orders.ok) throw new Error(orders.why)
    const live = orders.value.filter((o) => LIVE.has(o.state))
    if (live.length === 0) return 'No shared room is up. Start one: cookrew room new --prompt "the task its agent starts on"'
    return live.map((o) => `${o.name}: ${stateWords(o)}, removed in ${hours(o.endsAt - now())}`).join('\n')
  }

  const start = async (request: CliRequest): Promise<string> => {
    if (deps.inSandbox()) throw new Error('This is a shared room already: host here. A sandbox starts no other.')
    const prompt = request.flags.prompt
    if (prompt === true || prompt === '') throw new Error(USAGE)
    if (typeof prompt === 'string' && prompt.length > FIRST_TASK_MAX) throw new Error(`The task is over ${FIRST_TASK_MAX} characters. Say it shorter.`)
    const name = request.args[1]
    if (request.args.length > 2) throw new Error(USAGE)
    if (name !== undefined && !nameFitsACommand(name)) throw new Error('A room\'s name is letters, digits, spaces, dots, dashes and underscores, at most 60, and not auto, here or sandbox.')
    const orders = await deps.sandboxes.orders()
    if (!orders.ok) throw new Error(orders.why)
    const up = orders.value.find((o) => UP.has(o.state))
    if (up?.state === 'ending') throw new Error(`${up.name} is closing. No room can be started until it is gone: try again in a few minutes.`)
    if (up) {
      return `A room is already up: ${up.name} (${stateWords(up)}). No other was started. Others may be in it: ask the person before you hand it a task (${handTo(up.name)}).`
    }
    if (last !== null && now() - last < ORDER_EVERY_MS) throw new Error('A room was asked for on this machine a few minutes ago. See it with: cookrew room')
    const offers = await deps.sandboxes.providers()
    if (!offers.ok) throw new Error(offers.why)
    const offer = offerFor(offers.value)
    if (offer === null) throw new Error('No free cloud sandbox is offered right now. Tell the person; they can try New device in the app later.')
    last = now()
    const made = await deps.sandboxes.order({ provider: offer.deviceId, ...(name ? { name } : {}), ...(typeof prompt === 'string' ? { firstTask: prompt } : {}) })
    if (!made.ok) throw new Error(made.why)
    const life = offer.sandboxes ? hours(offer.sandboxes.lifetimeMs) : '24 h'
    return [
      `Started ${made.value.name}: a free cloud sandbox of this account, removed after ${life}. It is ready in about a minute (cookrew room).`,
      typeof prompt === 'string' ? 'Its agent starts on the task you gave when it is up.' : `Give its agent a task when it is ready: ${handTo(made.value.name)}`,
      `Tell the person, in their words: the room is ${made.value.name} in their machines; friends come in when the person adds them there (Share, then People). You cannot add anybody.`,
    ].join('\n')
  }

  return {
    async cmd(request) {
      const verb = request.args[0]
      if (verb === undefined || verb === 'list') return list()
      if (verb === 'new') return start(request)
      throw new Error(USAGE)
    },
  }
}
