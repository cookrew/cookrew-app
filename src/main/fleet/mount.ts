// One fleet service per companion server, made on first use from the deps
// the server already holds. Kept here so mobile-server.ts mounts the routes in
// a few lines and learns nothing about how the snapshot is made.

import type { EventEmitter } from 'node:events'
import type { AgentTuning } from '../../shared/agent-tuning'
import type { GitInfo } from '../../shared/model'
import type { TurnRecord } from '../../shared/turn'
import type { MachineCredit, MachineDisplay, MachineProfile } from '../../shared/fleet'
import type { BoardSources } from '../board-index'
import { machineProfile, provisionalProfile } from '../machine-profile'
import { createScrubber } from '../scrub'
import type { WorkspaceStore } from '../store'
import type { StreamService } from '../stream-service'
import { createLastSaidBook, lastSaidReader } from './last-said'
import { createRestReplyBook, restReplyReader, type RestReplyBook } from './rest-reply'
import { restReplyKeeper } from './rest-reply-kept'
import { runAtIdle } from './prewarm'
import { createFleetService, type FleetService } from './service'
import { levelsSourcesFrom, type FleetRuntime } from './sources'

export interface FleetMountDeps {
  store: WorkspaceStore
  turns: EventEmitter
  board?: BoardSources
  tuning?: { fleet: () => Record<string, AgentTuning> }
  tuningBus?: EventEmitter
  identity?: { account: () => { name: string } | null }
  /** Each card's subagents and monitors: a card holding either never reads offline (phase.ts · phaseOfSilence). */
  subagents?: FleetRuntime['subagents']
  monitors?: FleetRuntime['monitors']
  /** The one transcript reader: a card's last message where it is not Claude's file (last-said.ts). */
  stream?: Pick<StreamService, 'tailState'>
  /** A prebuilt service (tests); otherwise one is made from the fields above. */
  fleet?: FleetService
}

const services = new WeakMap<object, FleetService>()

/** The profile as far as the probe has got: provisional until it answers, then fixed for the run. */
let profile: MachineProfile = provisionalProfile()
const profileListeners = new Set<() => void>()
let probing = false

/** A machine fact that is read each build moved (today's credit): every fleet service builds again. */
export function fleetMachineChanged(): void {
  for (const listener of profileListeners) listener()
}

function startProbe(): void {
  if (probing) return
  probing = true
  void machineProfile().then((answer) => {
    profile = answer
    for (const listener of profileListeners) listener()
  })
}

export interface FleetMountOptions {
  appVersion: () => string | null
  /** Tokens this desktop holds (the pairing token): scrubbed by value from every line. */
  tokens: () => readonly (string | null | undefined)[]
  /** The desktop's display (machine-display.ts); absent, the feed sends none. */
  display?: () => MachineDisplay | null
  /** Today's model credit (fleet/machine-credit.ts); absent, the feed says none. */
  credit?: () => MachineCredit | null
  /** Told how long each build held the main thread (loop-health.ts · fleetBuild). */
  observe?: (ms: number) => void
  /**
   * A card's turns as GET /turns answers them: an offline agent's newest reply is read from them (rest-reply.ts).
   * Absent, the feed says nothing of it and a view asks each ledger.
   */
  turnsOf?: (terminalId: string) => Promise<readonly TurnRecord[]>
  /** Subscribe to the marks written (a read is one): the card's newest reply is read again. Returns the unlisten. */
  onMarkWrite?: (listener: (terminalId: string) => void) => () => void
  /**
   * The file what is known of those replies is kept in between starts (rest-reply-kept.ts): the first snapshot
   * after a start says what the run before knew. Absent, nothing is kept.
   */
  restKeptFile?: string
}

/**
 * The book of offline agents' newest replies, told of every mark written and kept in its file between starts;
 * none without a way to a card's turns.
 */
export function restReplyBookFor(
  options: Pick<FleetMountOptions, 'turnsOf' | 'onMarkWrite' | 'restKeptFile'>
): RestReplyBook | undefined {
  if (!options.turnsOf) return undefined
  const kept = options.restKeptFile ? { kept: restReplyKeeper(options.restKeptFile) } : {}
  const book = createRestReplyBook(restReplyReader(options.turnsOf), kept)
  options.onMarkWrite?.((terminalId) => book.touch(terminalId))
  return book
}

export function fleetServiceFor(deps: FleetMountDeps, options: FleetMountOptions): FleetService | null {
  if (deps.fleet) return deps.fleet
  if (!deps.board) return null
  const known = services.get(deps)
  if (known) return known
  startProbe()
  const service = createFleetService(
    levelsSourcesFrom({
      store: deps.store,
      board: deps.board,
      turns: deps.turns,
      tuning: deps.tuning,
      tuningBus: deps.tuningBus,
      subagents: deps.subagents,
      monitors: deps.monitors,
      lastSaid: createLastSaidBook(lastSaidReader(deps.stream)),
      restReply: restReplyBookFor(options),
      machine: {
        name: () => deps.identity?.account()?.name ?? null,
        appVersion: options.appVersion(),
        profile: () => profile,
        display: options.display,
        credit: options.credit
      },
      onProfile: (listener) => {
        profileListeners.add(listener)
        return () => void profileListeners.delete(listener)
      },
      scrub: createScrubber({ tokens: options.tokens }),
      observe: options.observe
    })
  )
  services.set(deps, service)
  return service
}

/** How long after the companion server starts the prewarm begins: boot has its own work first. */
export const FLEET_PREWARM_DELAY_MS = 15_000

/**
 * Pay the cold first build at idle, so the first shell to open a machine does
 * not. Once per server; nothing happens when the board is not wired.
 */
export function prewarmFleet(deps: FleetMountDeps, options: FleetMountOptions, delayMs = FLEET_PREWARM_DELAY_MS): void {
  const timer = setTimeout(() => {
    try {
      const service = fleetServiceFor(deps, options)
      if (service) void runAtIdle(service.prewarmSteps())
    } catch (error) {
      // A prewarm that cannot start is a first request that builds cold, nothing worse.
      console.error('Fleet prewarm could not start:', error)
    }
  }, delayMs)
  timer.unref?.()
}
