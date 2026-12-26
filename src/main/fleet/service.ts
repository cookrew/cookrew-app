// THE FLEET SERVICE: one snapshot per CHANGE, not per request.
//
// Change signals (store, turns, probe, tuning) only mark the snapshot dirty —
// a boolean, whatever their rate. The snapshot is rebuilt:
//   - on a GET that finds it dirty (no stream open: nothing pays in between);
//   - FLEET_PUSH_MS after the first signal of a burst while a stream is open,
//     so a delta reaches the shell well inside a second.
// A rebuild whose content is byte-identical to the last one is no change: no
// rev, no event, the same body and ETag. One that differs is diffed into
// deltas, each rev = previous + 1, sent to every open stream.

import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { FLEET_VERSION } from '../../shared/fleet'
import type { AgentTuning } from '../../shared/agent-tuning'
import type { BoardPhase } from '../../shared/board'
import type { GitInfo, TerminalNodeData, WorkspaceMeta, WorkspaceState } from '../../shared/model'
import type { TerminalActivity, TurnRecord } from '../../shared/turn'
import type { Harness, FleetEvent, FleetSnapshot, WorkspaceTrait } from '../../shared/fleet'
import { scrubShapes, type Scrub } from '../scrub'
import { buildFleet, type PhaseMemory } from './build'
import type { LastSaidBook } from './last-said'
import type { RestReplyBook } from './rest-reply'
import { diffFleet, sameJson, stampRevs } from './diff'
import { RowMemo } from './row-memo'

/** Coalescing window for stream pushes. Well inside the 1 s promise, wide enough to batch a turn's chatter. */
export const FLEET_PUSH_MS = 400

/** Past this many deltas in one rebuild, a fresh snapshot is cheaper to send and to apply. */
export const FLEET_MAX_DELTAS = 48

export interface FleetSources {
  workspaces: () => readonly WorkspaceMeta[]
  focusedId: () => string | null
  /** Any workspace: the focused one from memory, a background one from disk. */
  workspaceState: (id: string) => WorkspaceState
  /** The board's L1 (verified activities). */
  live: () => readonly TerminalActivity[]
  /** The board's L2. */
  probe: () => ReadonlyMap<string, BoardPhase>
  /** The board's L3: each agent's turns, or its newest alone with `turnCounts` saying how many there are. */
  ledger: () => ReadonlyMap<string, readonly TurnRecord[]>
  /** How many turns each agent's whole ledger holds, where `ledger` gives its newest alone. */
  turnCounts?: () => ReadonlyMap<string, number>
  /** Every card's dials, read once per build. */
  tuning: () => Readonly<Record<string, AgentTuning>>
  harnessOf: (node: TerminalNodeData) => Harness
  machine: () => FleetSnapshot['machine']
  /** Subscribe to every change signal; returns the unlisten. */
  onChange: (listener: () => void) => () => void
  /** Hold the probe sampler open while a stream is; returns the release. */
  holdProbe?: () => () => void
  scrub?: Scrub
  now?: () => number
  /** Build-time observer (loop health), ms of main thread per build. */
  observe?: (ms: number) => void
  /** A workspace's traits (traits.ts); cached by the lookup, so a build pays a stat or two. */
  traits?: (meta: WorkspaceMeta) => readonly WorkspaceTrait[]
  /** Cards holding live state (a monitor or shell watching, a subagent running); absent = none known. */
  stateful?: () => ReadonlySet<string>
  /** Each card's last message (last-said.ts); a build hands it the agents it saw. */
  lastSaid?: LastSaidBook
  /** Each offline card's newest reply and whether it was read (rest-reply.ts); a build hands it the agents it saw. */
  restReply?: RestReplyBook
}

export interface FleetCurrent {
  snapshot: FleetSnapshot
  /** The serialized snapshot, made once per change, when first asked for. */
  readonly body: Buffer
  /** Content hash of `body`. */
  readonly etag: string
}

export interface FleetStats {
  builds: number
  changes: number
  lastBuildMs: number
  maxBuildMs: number
  streams: number
  rev: number
}

export interface FleetService {
  current: () => FleetCurrent
  /** Open a stream: the first event is a snapshot, then every delta. */
  subscribe: (send: (event: FleetEvent) => void) => () => void
  /**
   * The cold first build cut into steps (prewarm.ts runs each at a quiet
   * moment): each workspace's state, the ledger, the dials, then the build.
   */
  prewarmSteps: () => Array<() => void>
  stats: () => FleetStats
  close: () => void
}

/**
 * The body and its tag are for a GET. A stream sends deltas, so most snapshots
 * are never asked for theirs: they are made on the first ask, and kept.
 */
function currentOf(snapshot: FleetSnapshot): FleetCurrent {
  let made: { body: Buffer; etag: string } | null = null
  const make = (): { body: Buffer; etag: string } => {
    if (made === null) {
      const body = Buffer.from(JSON.stringify(snapshot))
      made = { body, etag: createHash('sha1').update(body).digest('base64url') }
    }
    return made
  }
  return {
    snapshot,
    get body() {
      return make().body
    },
    get etag() {
      return make().etag
    }
  }
}

export function createFleetService(sources: FleetSources, pushMs: number = FLEET_PUSH_MS): FleetService {
  const now = sources.now ?? (() => Date.now())
  const scrub = sources.scrub ?? scrubShapes
  const streams = new Set<(event: FleetEvent) => void>()
  let memory = new Map<string, PhaseMemory>()
  let latest: FleetCurrent | null = null
  const rows = new RowMemo()
  let dirty = true
  let timer: ReturnType<typeof setTimeout> | null = null
  let unlisten: (() => void) | null = null
  let releaseProbe: (() => void) | null = null
  const stats = { builds: 0, changes: 0, lastBuildMs: 0, maxBuildMs: 0 }

  const broadcast = (events: readonly FleetEvent[]): void => {
    for (const send of streams) {
      for (const event of events) {
        try {
          send(event)
        } catch (error) {
          console.error('Fleet stream send failed:', error)
        }
      }
    }
  }

  const rebuild = (): FleetCurrent => {
    const started = performance.now()
    const focusedWorkspaceId = sources.focusedId()
    const tuning = sources.tuning()
    const workspaces = sources.workspaces().map((meta) => ({ meta, state: sources.workspaceState(meta.id) }))
    const built = buildFleet({
      workspaces,
      focusedWorkspaceId,
      live: new Map(sources.live().map((activity) => [activity.terminalId, activity])),
      probe: sources.probe(),
      ledger: sources.ledger(),
      turnCounts: sources.turnCounts?.(),
      tuning: (id) => tuning[id] ?? null,
      harnessOf: sources.harnessOf,
      memory,
      now: now(),
      scrub,
      traits: sources.traits,
      stateful: sources.stateful,
      lastSaid: sources.lastSaid?.held(),
      restReply: sources.restReply?.held(),
      rows
    })
    memory = built.memory
    const seen = workspaces.flatMap(({ state }) =>
      state.nodes.flatMap((node) => {
        const phase = node.kind === 'terminal' ? memory.get(node.id)?.phase : undefined
        return node.kind === 'terminal' && phase !== undefined ? [{ node, phase }] : []
      })
    )
    sources.lastSaid?.see(seen)
    sources.restReply?.see(seen.map(({ node, phase }) => ({ id: node.id, phase })))
    const machine = sources.machine()
    dirty = false
    stats.builds += 1
    const before = latest?.snapshot
    // Rows that did not move are the SAME objects (row-memo.ts), so an unchanged
    // fleet is told by a couple of hundred pointer compares, not by its JSON.
    if (
      latest !== null &&
      before !== undefined &&
      before.focusedWorkspaceId === focusedWorkspaceId &&
      sameJson(before.workspaces, built.workspaces) &&
      sameJson(before.machine, machine)
    ) {
      finishBuild(started)
      return latest
    }
    const deltas = before ? diffFleet(before, { focusedWorkspaceId, workspaces: built.workspaces }) : []
    const rev = before ? before.rev : 0
    const resync = before !== undefined && (deltas.length === 0 || deltas.length > FLEET_MAX_DELTAS)
    const nextRev = before === undefined ? 1 : resync ? rev + 1 : rev + deltas.length
    const snapshot: FleetSnapshot = {
      v: FLEET_VERSION,
      rev: nextRev,
      at: now(),
      machine,
      focusedWorkspaceId,
      workspaces: built.workspaces
    }
    latest = currentOf(snapshot)
    if (before) {
      stats.changes += 1
      broadcast(resync ? [{ type: 'snapshot', snapshot }] : stampRevs(rev, deltas))
    }
    finishBuild(started)
    return latest
  }

  const finishBuild = (started: number): void => {
    const ms = performance.now() - started
    stats.lastBuildMs = ms
    stats.maxBuildMs = Math.max(stats.maxBuildMs, ms)
    try {
      sources.observe?.(ms)
    } catch {
      // An observer's failure is not the build's.
    }
  }

  const onSignal = (): void => {
    dirty = true
    if (streams.size === 0 || timer !== null) return
    timer = setTimeout(() => {
      timer = null
      if (!dirty || streams.size === 0) return
      try {
        rebuild()
      } catch (error) {
        console.error('Fleet rebuild failed:', error)
      }
    }, pushMs)
    timer.unref?.()
  }

  /** Listen from the first use on; a service nobody asked never subscribes to anything. */
  const listen = (): void => {
    if (unlisten === null) unlisten = sources.onChange(onSignal)
  }

  const current = (): FleetCurrent => {
    listen()
    return dirty || latest === null ? rebuild() : latest
  }

  return {
    current,
    subscribe: (send) => {
      const opening = current()
      send({ type: 'snapshot', snapshot: opening.snapshot })
      streams.add(send)
      if (streams.size === 1 && sources.holdProbe) releaseProbe = sources.holdProbe()
      let closed = false
      return () => {
        if (closed) return
        closed = true
        streams.delete(send)
        if (streams.size === 0) {
          releaseProbe?.()
          releaseProbe = null
        }
      }
    },
    prewarmSteps: () => [
      ...sources.workspaces().map((meta) => () => void sources.workspaceState(meta.id)),
      () => void sources.ledger(),
      () => void sources.tuning(),
      () => void current()
    ],
    stats: () => ({ ...stats, streams: streams.size, rev: latest?.snapshot.rev ?? 0 }),
    close: () => {
      if (timer) clearTimeout(timer)
      timer = null
      unlisten?.()
      unlisten = null
      releaseProbe?.()
      releaseProbe = null
      sources.lastSaid?.close()
      sources.restReply?.close()
      streams.clear()
    }
  }
}
