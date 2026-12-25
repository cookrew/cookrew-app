import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loopbackDialer } from '../canvas-bridge'
import type { SealStreamHandler } from '../canvas-seal-terminus'
import type { DiscoveryEnv } from '../route/discovery'
import { providersFile } from '../route/remote-ports'
import type { ShareKeys } from '../route/share-keys'
import type { SecretSealer } from '../secrets-store'
import { DEFAULT_DAILY_USD } from '../../shared/share-devices'
import type { LiveValues } from '../../shared/launch-settings'
import type { GuideOs } from '../../shared/devices-guide'
import { MAGPIE_FORWARD_PORTS, type MagpieRemoteList } from '../../shared/remote-magpie'
import type { Fields } from '../../shared/seal2/frames'
import type { Seal2Stream } from '../../shared/seal2/stream'
import { BOUND_KEYS_FILE, createBoundKeys, fileStorage, type BoundKeys } from './bound-keys'
import { BLOCKED_REVOKES_FILE, filePendingRevokes, forgetBlockedDesktop, type BlockedResult } from './blocked'
import { createAutoConnect, DECLINED_FILE, fileDeclined } from './auto-connect'
import { createMagpieForwarder } from './forward'
import { connectRemote, createRemotesStore, disconnectRemote, perComputer, REMOTES_FILE, resumeRemotes, unackedPeers, type ConnectAnswer, type ConnectDeps } from './remotes'
import { createOwnKey } from './own-key'
import { sourceListed, sourceTidied, type OwnSourceDeps } from './own-source'
import { createMagpieServe } from './serve'
import { remoteSwitchedOn } from './switches'
import { ackKeyOver, askKeyOver, magpieProviders, returnKeyOver } from './wire'

/**
 * MAGPIE ACROSS THE OWNER'S COMPUTERS, PUT TOGETHER (lane Magpie). Both ends live
 * in every app: the `magpie` stream kind the terminus answers (serve.ts: this
 * computer's Magpie for the others) and the loopback forwarder (forward.ts: the
 * others' Magpies for this one), plus the three owner-only calls the Routing
 * panel and first run use to connect to another computer.
 */

export interface MagpieRemoteDeps {
  /** ~/.cookrew */
  readonly base: string
  switches(): LiveValues | null
  shareKeys(): ShareKeys | null
  gatewayPort(): number | null
  openStream(peer: string, kind: string, fields: Fields): Promise<Seal2Stream>
  /** The account's desktops (registry), or null when they cannot be had; a throw's message says why. */
  desktops(): Promise<{ id: string; name: string; online: boolean; os: GuideOs | null; arch: string | null; sandbox?: boolean }[] | null>
  /** This desktop's account device id, or null when signed out. */
  selfId(): string | null
  readonly sealer: SecretSealer | null
  magpieBin(): string | null
  /**
   * The served-seat gate (seat-gate.ts: lane Seatbelt's servedSeatGate on macOS, no served terminal on
   * the canvas elsewhere). Asked before every connect and before every re-acknowledgement points a
   * provider, and (cached: an open answer 30 s, a shut one 5 s) on every forwarded request. False or a
   * throw refuses. Required: there is no default.
   */
  seatGate(): Promise<boolean>
  /**
   * May this desktop be connected without a press (auto-connect.ts): not blocked, and its six words
   * compared where the policy asks for that (seal-pins.ts · allows). Absent: none is connected by itself.
   */
  allowed?(peer: string): boolean
  /** A computer was connected by itself: the routing catalog is read again (catalog-refresh.ts). */
  connected?(): void
  /** Is this loopback connection's far end this user's magpie (caller.ts)? */
  callerIsMagpie(clientPort: number): Promise<boolean>
  /** The forwarder's port; tests pass 0. */
  readonly forwardPort?: number
  /** Tests shorten it; defaults to PORT_RETRY_MS. */
  readonly portRetryMs?: number
  env(): DiscoveryEnv
  log(line: string): void
  /** The share-keys audit (route/share-audit.ts), for what a blocked desktop's keys came to; log() when absent. */
  audit?(line: string): void | Promise<void>
}

export interface MagpieRemote {
  readonly serve: SealStreamHandler
  /** Stop honouring a key over the seal and cut its streams, before it is revoked (serve.ts). */
  unbind(id: string): void
  /** The switches may have changed: answers still streaming either way are cut when either is off (serve.ts, forward.ts). */
  switchesChanged(): void
  /**
   * A served seat started or ended (relay verification L2): the gate's cached answer is dropped, so the
   * next forwarded request asks it afresh. An old-profile seat reattached after an open answer never
   * rides on that answer.
   */
  seatsChanged(): void
  /**
   * A desktop the owner said is NOT THE SAME (seal-blocked.ts), now or at a launch sweep: its keys here
   * unbound then revoked, its remote here dropped (blocked.ts). Never rejects.
   */
  blocked(deviceId: string): Promise<BlockedResult>
  readonly boundKeys: BoundKeys
  start(): Promise<void>
  stop(): Promise<void>
  /** The forwarder's port while it runs. */
  port(): number | null
  list(): Promise<MagpieRemoteList>
  connect(peer: unknown, name: unknown): Promise<ConnectAnswer>
  disconnect(peer: unknown): Promise<{ ok: true } | { ok: false; why: string }>
  /** Connect the account's other online desktops now, as start and the minute's poll do (auto-connect.ts). */
  autoConnect(reason: string): Promise<void>
}

/** How long the gate's answer is kept for forwarded requests. */
/** How long a key request may take: longer than B's slowest issue, so A never drops a key B still makes. */
const ASK_KEY_MS = 300_000
/** How long an acknowledgement or a give-back may take before it counts as unheard. */
const SMALL_TALK_MS = 60_000
/** How often a key still waiting for its acknowledgement is said again. */
const RESUME_MS = 5 * 60_000
/** How often a port another program holds is tried again. */
const PORT_RETRY_MS = 3_000
/** How long the gate's answer is kept for forwarded requests: Seatbelt's check scans every process (lsof). */
const GATE_OPEN_MS = 30_000
/** A shut answer is asked again sooner: the owner restarting a served session should not wait long. */
const GATE_SHUT_MS = 5_000

const myName = (): string => os.hostname().replace(/\.local$/i, '') || 'this computer'

export function createMagpieRemote(deps: MagpieRemoteDeps): MagpieRemote {
  const boundKeys = createBoundKeys(fileStorage(path.join(deps.base, BOUND_KEYS_FILE)))
  const remotes = createRemotesStore(path.join(deps.base, REMOTES_FILE), deps.sealer)
  const providers = magpieProviders(() => deps.magpieBin(), () => deps.env())
  // A key request waits behind B's Magpie CLI: about six calls of up to 20 s each, plus its queue.
  const askKey = askKeyOver((peer, kind, fields) => deps.openStream(peer, kind, fields), { deadlineMs: ASK_KEY_MS })
  // Small answers: a minute each, so a silent peer never holds the connect lane for long.
  const ackKey = ackKeyOver((peer, kind, fields) => deps.openStream(peer, kind, fields), { deadlineMs: SMALL_TALK_MS })
  const lane = perComputer()
  const returnKey = returnKeyOver((peer, kind, fields) => deps.openStream(peer, kind, fields), { deadlineMs: SMALL_TALK_MS })

  /** Every key given to another computer uses this one's own accounts only (own-key.ts). */
  const ownKey = createOwnKey({
    readProviders: () => readFileSync(providersFile(deps.env()), 'utf8'),
    readKeys: () => readFileSync(path.join(path.dirname(providersFile(deps.env())), 'caller-keys.json'), 'utf8'),
    magpie: (args) => providers.run(args),
    log: (line) => deps.log(line)
  })

  /** The account's computers by name, as last read; a list asked for before the first read waits for one. */
  let accountNames: readonly string[] | null = null
  const desktops = async (): ReturnType<MagpieRemoteDeps['desktops']> => {
    const read = await deps.desktops()
    if (read !== null) accountNames = read.map((d) => d.name)
    return read
  }
  const computers = async (): Promise<readonly string[]> => {
    if (accountNames === null) await desktops().catch(() => null)
    return [...new Set([...(accountNames ?? []), ...remotes.list().map((r) => r.name), myName()])]
  }

  const serve = createMagpieServe({
    switches: () => deps.switches(),
    gatewayPort: () => deps.gatewayPort(),
    keys: boundKeys,
    magpieHere: () => deps.magpieBin() !== null,
    listKeys: async () => {
      const keys = deps.shareKeys()
      if (keys === null) throw new Error('Magpie is not installed here.')
      return keys.listed()
    },
    issue: async (device, permitted) => {
      const keys = deps.shareKeys()
      if (keys === null) return { ok: false, why: 'Magpie is not installed on that computer.' }
      const made = await keys.issue({ device, dailyUsd: DEFAULT_DAILY_USD }, permitted, { handover: false })
      if (!made.ok) return made
      // Not held to its own yet: every request with it asks again before it is served (ownOnly).
      await ownKey.opened(made.shared.id)
      return { ok: true, key: made.key, id: made.shared.id }
    },
    revoke: async (id) => {
      const keys = deps.shareKeys()
      return keys === null ? { ok: false, why: 'Magpie is not installed here.' } : keys.revoke(id)
    },
    // The other computer stored its key and proved it over its own session: B's warning for it is settled.
    acknowledge: async (id) => {
      const keys = deps.shareKeys()
      return keys === null ? { ok: false, why: 'Magpie is not installed here.' } : keys.acknowledge(id)
    },
    ownOnly: (id) => ownKey.held(id),
    dial: (port) => loopbackDialer(port),
    name: myName,
    log: (line) => deps.log(line)
  })

  /** The gate's answer for forwarded requests, kept a while (one ask in flight is shared): a check per request is slow. */
  let gateSeen: { at: number; ok: Promise<boolean>; answer: boolean | null } | null = null
  const gateNow = (): Promise<boolean> => {
    const now = Date.now()
    const keep = gateSeen?.answer === true ? GATE_OPEN_MS : GATE_SHUT_MS
    // Still asking (answer null), or asked recently enough: the same answer. A clock moved back asks again.
    if (gateSeen !== null && now >= gateSeen.at && (gateSeen.answer === null || now - gateSeen.at <= keep)) return gateSeen.ok
    const asked: { at: number; ok: Promise<boolean>; answer: boolean | null } = { at: now, ok: Promise.resolve(false), answer: null }
    asked.ok = deps.seatGate().then((ok) => ok === true, () => false).then((ok) => {
      asked.answer = ok
      return ok
    })
    gateSeen = asked
    return asked.ok
  }
  const source: OwnSourceDeps = {
    store: remotes,
    entries: () => providers.entries(),
    magpie: (args) => providers.run(args),
    changed: () => deps.connected?.(),
    log: (line) => deps.log(line)
  }
  const unfinished = (error: unknown): void => deps.log(`magpie remote: a source was left as it is: ${error instanceof Error ? error.message : 'unknown'}`)
  const forwarder = createMagpieForwarder({
    switches: () => deps.switches(),
    keyFor: (peer) => remotes.keyFor(peer),
    openStream: (peer, kind, fields) => deps.openStream(peer, kind, fields),
    callerAllowed: (request) => deps.callerIsMagpie(request.socket.remotePort ?? 0),
    open: gateNow,
    computers,
    listed: (peer, own) => void lane('connect', () => sourceListed(peer, own, source)).catch(unfinished),
    log: (line) => deps.log(line)
  })
  const forwardPort = deps.forwardPort ?? MAGPIE_FORWARD_PORTS[0]
  /**
   * Hold the forwarder's port, whatever the gate says: an unheld port could be taken by whatever
   * Magpie's providers would then send prompts to. While the gate is shut every request is refused
   * (open() above), so holding the port lets nothing through.
   */
  let portTaken = false
  const ensureForwarder = async (): Promise<boolean> => {
    if (forwarder.port() !== null) return true
    try {
      await forwarder.listen(forwardPort)
      portTaken = false
      return true
    } catch (error) {
      if (!portTaken) deps.log(`magpie remote: the forwarder could not take 127.0.0.1:${forwardPort}: ${error instanceof Error ? error.message : 'unknown'}`)
      portTaken = true
      return false
    }
  }
  /**
   * Another Cookrew (the one this replaces, on its way out) may hold the port at the start: tried
   * until it lets go, as the phone's port is (mobile-server.ts · listenWithRetry). Tried once, no
   * other computer's Magpie could be reached until the next launch (2026-12-26).
   */
  let holdTimer: ReturnType<typeof setInterval> | null = null
  const letGoOfHoldTimer = (): void => {
    if (holdTimer !== null) clearInterval(holdTimer)
    holdTimer = null
  }
  const keepTrying = (): void => {
    if (holdTimer !== null) return
    holdTimer = setInterval(() => {
      void ensureForwarder().then((held) => {
        if (held) letGoOfHoldTimer()
      })
    }, deps.portRetryMs ?? PORT_RETRY_MS)
    holdTimer.unref?.()
  }

  /**
   * Keys kept but never acknowledged (a crash, a broken stream) are said again: one computer per turn of
   * the connect lane, so an owner's Connect or Disconnect waits behind one computer at most (review M2).
   */
  let resumeTimer: ReturnType<typeof setInterval> | null = null
  let stopped = false
  /** One pass at a time: a pass longer than the timer's beat must not start a second one behind it. */
  let resuming: Promise<void> | null = null
  const resume = (): Promise<void> => {
    if (resuming !== null) return resuming
    const pass = (async () => {
      for (const peer of unackedPeers(remotes)) {
        if (stopped) return
        await lane('connect', () => resumeRemotes(connectDeps, peer)).catch(() => undefined)
      }
    })().finally(() => {
      resuming = null
    })
    resuming = pass
    return pass
  }
  /** Keys of blocked desktops still to revoke (blocked.ts): ids only. */
  const pendingRevokes = filePendingRevokes(path.join(deps.base, BLOCKED_REVOKES_FILE))
  const connectDeps: ConnectDeps = {
    magpieHere: () => deps.magpieBin() !== null,
    switches: () => deps.switches(),
    store: remotes,
    askKey,
    ackKey,
    returnKey,
    addProvider: (id, url, name) => providers.add(id, url, name),
    setProvider: (id, url) => providers.set(id, url),
    removeProvider: (id) => providers.remove(id),
    providers: () => providers.entries(),
    forwarderPort: () => forwarder.port(),
    seatGate: () => deps.seatGate(),
    myName
  }

  /** The computers the owner stopped using by hand: never connected again by themselves (L548). */
  const declined = fileDeclined(path.join(deps.base, DECLINED_FILE))
  const connectHere = (peer: unknown, name: unknown): Promise<ConnectAnswer> =>
    lane('connect', async () => {
      // A gate that failed at start may pass now: the forwarder is opened here then, not reported as taken.
      await ensureForwarder()
      const answer = await connectRemote(peer, name, connectDeps)
      if (answer.ok) await sourceTidied(String(peer), source).catch(unfinished)
      return answer
    })
  /** The computers connected before their sources were named and capped. */
  const tidyAll = async (): Promise<void> => {
    for (const { peer } of remotes.list()) {
      if (stopped) return
      await lane('connect', () => sourceTidied(peer, source))
    }
  }
  const heldHere = (peer: string): boolean => {
    try {
      return remotes.usable(peer)
    } catch {
      // Unreadable: nothing is asked for that could take a second key.
      return true
    }
  }
  const auto = createAutoConnect({
    switchedOn: () => remoteSwitchedOn(() => deps.switches()),
    magpieHere: () => deps.magpieBin() !== null,
    selfId: () => deps.selfId(),
    desktops,
    held: heldHere,
    allowed: (peer) => deps.allowed?.(peer) ?? false,
    declined,
    connect: async (peer, name) => {
      const answer = await connectHere(peer, name)
      if (answer.ok) deps.connected?.()
      return answer
    },
    log: (line) => deps.log(line)
  })

  return {
    serve,
    unbind: (id) => serve.unbind(id),
    blocked: (deviceId) =>
      lane('connect', () =>
        forgetBlockedDesktop(deviceId, {
          pending: pendingRevokes,
          bound: (device) => boundKeys.list().filter((k) => k.peer === device).map((k) => k.id),
          listed: async () => {
            const keys = deps.shareKeys()
            return keys === null ? null : (await keys.listed()).map((row) => row.id)
          },
          unbind: (id) => serve.unbind(id),
          revoke: async (id) => {
            const keys = deps.shareKeys()
            return keys === null ? { ok: false as const, why: 'Magpie is not installed here.' } : keys.revoke(id)
          },
          dropRemote: async (device) => {
            const found = remotes.list().find((r) => r.peer === device)
            if (found === undefined) return false
            // Nothing given back: that desktop is refused on every lane.
            remotes.remove(device)
            await providers.remove(found.providerId).catch(() => undefined)
            return true
          },
          audit: (line) => (deps.audit ?? deps.log)(line)
        })
      ).catch((): BlockedResult => ({ revoked: [], failed: [], dropped: false })),
    seatsChanged: () => {
      gateSeen = null
    },
    // Both ends of this computer: answers it serves to others, and answers its own Magpie gets from others.
    switchesChanged: () => {
      serve.switchesChanged()
      forwarder.switchesChanged()
      if (!stopped && remoteSwitchedOn(() => deps.switches())) void auto.nudge('switched on')
    },
    boundKeys,
    // One port, always the same: Magpie's providers name it, so taking another would send them elsewhere.
    start: async () => {
      stopped = false
      if (!(await ensureForwarder())) keepTrying()
      await resume()
      if (!stopped) auto.start()
      if (!stopped && deps.magpieBin() !== null) void tidyAll().catch(unfinished)
      // Still waiting (the other computer offline, the relay down): said again every few minutes, until heard.
      if (resumeTimer === null && !stopped) {
        resumeTimer = setInterval(() => {
          if (unackedPeers(remotes).length > 0) void resume()
        }, RESUME_MS)
        resumeTimer.unref?.()
      }
    },
    stop: () => {
      stopped = true
      letGoOfHoldTimer()
      auto.stop()
      if (resumeTimer !== null) clearInterval(resumeTimer)
      resumeTimer = null
      return forwarder.close()
    },
    port: () => forwarder.port(),
    list: async () => {
      const self = deps.selfId()
      let unread: string | null = null
      const known = await desktops().catch((error: unknown) => {
        unread = error instanceof Error && error.message !== '' ? error.message : null
        return null
      })
      let connected: ReturnType<typeof remotes.list> = []
      let problem: string | null = null
      try {
        connected = remotes.list()
      } catch (error) {
        problem = error instanceof Error ? error.message : 'The list of connected computers is not readable.'
      }
      return {
        signedIn: self !== null,
        forwarder: forwarder.port(),
        sealed: remotes.sealed(),
        problem,
        desktopsWhy: known === null ? (unread ?? 'Your account’s computers could not be read. Try again.') : null,
        desktops: (known ?? [])
          .filter((d) => d.id !== self)
          .map((d) => {
            const c = connected.find((r) => r.peer === d.id)
            // Kept but not yet acknowledged: it carries nothing, so it is not shown as connected (Connect says it again).
            const providerId = c === undefined || c.acked === false ? null : c.providerId
            return { id: d.id, name: d.name, online: d.online, providerId, os: d.os, arch: d.arch, note: providerId === null ? auto.note(d.id) : null }
          }),
        desktopsKnown: known !== null
      }
    },
    // One lane for every computer: two computers of one name must not both take one provider id.
    // A press says the owner wants it: a computer they stopped using is connected by itself again.
    connect: (peer, name) => {
      if (typeof peer === 'string') declined.remove(peer)
      return connectHere(peer, name)
    },
    // Stopped by hand: remembered first, so no pass connects it again while it is taken down.
    disconnect: (peer) => {
      if (typeof peer === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(peer)) declined.add(peer)
      return lane('connect', () => disconnectRemote(peer, { store: remotes, returnKey, removeProvider: (id) => providers.remove(id) }))
    },
    autoConnect: (reason) => auto.nudge(reason)
  }
}
