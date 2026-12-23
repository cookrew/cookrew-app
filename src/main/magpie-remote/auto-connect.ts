import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from '../atomic-file'
import { NO_MAGPIE_HERE, type ConnectAnswer } from './remotes'

/**
 * THE ACCOUNT'S COMPUTERS USE EACH OTHER'S MAGPIE WITHOUT A PRESS (L548). While Magpie remote is on,
 * every other desktop of the account that is online, that this one may dial (its words compared where
 * the policy asks for that, never blocked), and that is not connected yet goes through the same connect
 * as "Use its Magpie" (remotes.ts · connectRemote): a key of its own, acknowledged, the provider pointed
 * at this computer's forwarder. Asked on start, when the switch turns on, after words are compared, and
 * once a minute while it runs, so a computer that comes online is connected within a minute.
 *
 * An offline computer is left alone and tried when it is back. A computer the owner stopped using by
 * hand is remembered and never connected again by itself; pressing "Use its Magpie" lifts that.
 */

export const DECLINED_FILE = 'magpie-remote-declined.json'
/** How often the account's desktops are read while the switch is on. */
export const AUTO_POLL_MS = 60_000
/** A computer that refused or failed waits this long before it is asked again (each ask can cost it one of its daily keys). */
export const AUTO_RETRY_MS = 10 * 60_000

export interface Declined {
  has(peer: string): boolean
  add(peer: string): void
  remove(peer: string): void
}

/** The computers the owner stopped using by hand, by account device id. A damaged file reads as every one declined. */
export function fileDeclined(file: string): Declined {
  const read = (): string[] | null => {
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as { code?: unknown })?.code === 'ENOENT') return []
      return null
    }
    try {
      const parsed = JSON.parse(text) as { peers?: unknown }
      return Array.isArray(parsed.peers) && parsed.peers.every((p) => typeof p === 'string') ? (parsed.peers as string[]) : null
    } catch {
      return null
    }
  }
  const write = (peers: readonly string[]): void => {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    writeFileAtomic(file, `${JSON.stringify({ v: 1, peers })}\n`)
  }
  return {
    // A damaged file never lets a computer the owner turned away come back by itself.
    has: (peer) => read()?.includes(peer) ?? true,
    add: (peer) => {
      const held = read() ?? []
      if (!held.includes(peer)) write([...held, peer])
    },
    remove: (peer) => {
      // A damaged file is left as it is: rewriting it would forget the others the owner turned away.
      const held = read()
      if (held !== null && held.includes(peer)) write(held.filter((p) => p !== peer))
    }
  }
}

export function memoryDeclined(): Declined {
  const held = new Set<string>()
  return { has: (p) => held.has(p), add: (p) => void held.add(p), remove: (p) => void held.delete(p) }
}

export interface AutoDesktop {
  readonly id: string
  readonly name: string
  readonly online: boolean
  /** A sandbox device: never connected by itself, it serves what was shared into it. */
  readonly sandbox?: boolean
}

export interface AutoConnectDeps {
  switchedOn(): boolean
  /** Is Magpie on this computer? Until it is, nothing is asked of any other; the next pass after it is connects. */
  magpieHere(): boolean
  selfId(): string | null
  desktops(): Promise<readonly AutoDesktop[] | null>
  /** Already connected here, or kept and waiting for its acknowledgement (resumed elsewhere). */
  held(peer: string): boolean
  /** May this desktop be dialled: not blocked, and its words compared where the policy asks for that. */
  allowed(peer: string): boolean
  readonly declined: Declined
  connect(peer: string, name: string): Promise<ConnectAnswer>
  now?(): number
  log(line: string): void
}

export interface AutoConnect {
  /** Run a pass now (one at a time; a nudge during a pass runs one more after it). */
  nudge(reason: string): Promise<void>
  start(): void
  stop(): void
  /** Why this computer is not connected by itself yet, or null. */
  note(peer: string): string | null
}

/** Why the account's desktops could not be read, for the Your computers list. */
export function desktopsUnreadWords(reason: string): string {
  switch (reason) {
    case 'offline':
      return 'cookrew.dev could not be reached, so your other computers are not known right now.'
    case 'session-expired':
      return 'Your sign-in here has expired. Sign in again to see your other computers.'
    case 'no_account':
      return 'Sign in first: your computers find each other through your account.'
    case 'rate_limited':
      return 'cookrew.dev asked this computer to wait. Your computers show again in a minute.'
    default:
      return `cookrew.dev did not list your computers (${reason}).`
  }
}

export const WORDS_NOTE = 'Compare the six words for this computer on both screens first; it connects after.'
export const DECLINED_NOTE = 'You stopped using it, so it is not connected again by itself. Press Use its Magpie to connect.'

export function createAutoConnect(deps: AutoConnectDeps): AutoConnect {
  const now = deps.now ?? Date.now
  /** Peer → when it may be asked again, and what it last said. */
  const waits = new Map<string, { until: number; why: string }>()
  const words = new Set<string>()
  let running: Promise<void> | null = null
  let again = false
  let timer: ReturnType<typeof setInterval> | null = null

  const pass = async (reason: string): Promise<void> => {
    const self = deps.selfId()
    if (self === null || !deps.switchedOn() || !deps.magpieHere()) return
    const desktops = await deps.desktops().catch(() => null)
    if (desktops === null) return
    words.clear()
    for (const d of desktops) {
      if (d.id === self || d.sandbox === true) continue
      // Offline: nothing to say, and asked at once when it is back.
      if (!d.online) {
        waits.delete(d.id)
        continue
      }
      if (deps.held(d.id) || deps.declined.has(d.id)) continue
      if (!deps.allowed(d.id)) {
        words.add(d.id)
        continue
      }
      const waiting = waits.get(d.id)
      if (waiting !== undefined && now() < waiting.until) continue
      // The switch may have been turned off while an earlier computer connected.
      if (!deps.switchedOn()) return
      const answer = await deps.connect(d.id, d.name).catch((error: unknown): ConnectAnswer => ({ ok: false, why: error instanceof Error ? error.message : 'It did not answer.' }))
      if (answer.ok) {
        waits.delete(d.id)
        deps.log(`magpie remote: connected ${d.id.slice(0, 8)}… by itself (${reason})`)
      } else {
        waits.set(d.id, { until: now() + AUTO_RETRY_MS, why: answer.why })
        deps.log(`magpie remote: ${d.id.slice(0, 8)}… not connected by itself (${reason}): ${answer.why}`)
      }
    }
  }

  const nudge = (reason: string): Promise<void> => {
    if (running !== null) {
      again = true
      return running
    }
    const run = (async () => {
      let why = reason
      do {
        again = false
        await pass(why).catch(() => undefined)
        why = 'asked during a pass'
      } while (again)
    })().finally(() => {
      running = null
    })
    running = run
    return run
  }

  return {
    nudge,
    start: () => {
      void nudge('start')
      if (timer !== null) return
      timer = setInterval(() => void nudge('poll'), AUTO_POLL_MS)
      timer.unref?.()
    },
    stop: () => {
      if (timer !== null) clearInterval(timer)
      timer = null
    },
    note: (peer) => {
      if (deps.declined.has(peer)) return DECLINED_NOTE
      if (!deps.magpieHere()) return NO_MAGPIE_HERE
      if (words.has(peer)) return WORDS_NOTE
      return waits.get(peer)?.why ?? null
    }
  }
}
