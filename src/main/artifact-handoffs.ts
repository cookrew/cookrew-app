import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { BrowserHandoff } from '../shared/browser-handoff'
import { writeFileAtomic } from './atomic-file'

/**
 * AN ARTIFACT HANDED TO THE PERSON (design docs/artifact-mcp-design-2026-12-22),
 * the `handoff` tool's book. Like a browser handoff (browser-handoff.ts) it
 * puts the card in the person's HITL box as "needs you" and ends when they
 * hand it back, decline, or its deadline passes. Unlike one, it is KEPT on
 * disk: an app restart (an update) or the agent's call being cut off leaves
 * it open, and `handoff_wait` takes the wait up again.
 *
 * Its deadline is a browser handoff's (default 15 min, at most 60): while one
 * is open the machine's updater holds its restart, so an open handoff must
 * not hold it for long. Past it the agent asks again and the feedback written
 * meanwhile is still there.
 *
 * One open handoff per artifact AND PERSON (owner 2026-12-25: a host hands one card to every
 * player at once). The same agent asking again for the same artifact and person gets the
 * open one (so a call retried after a restart does not ask twice); another agent is refused
 * until every one on that artifact closes.
 */

export const ARTIFACT_HANDOFF_DEFAULT_MS = 15 * 60 * 1000
export const ARTIFACT_HANDOFF_MAX_MS = 60 * 60 * 1000
export const ARTIFACT_HANDOFF_MIN_MS = 30 * 1000
/** How long a closed handoff is still answered to handoff_wait. */
const CLOSED_KEPT_MS = 24 * 60 * 60 * 1000

export type ArtifactHandoffState = 'pending' | 'returned' | 'declined' | 'timeout' | 'cancelled'

export interface ArtifactHandoff {
  readonly id: string
  readonly artifactId: string
  readonly version: number
  readonly cardId: string
  readonly cardName: string
  readonly workspaceId: string
  readonly agentId: string
  readonly agentName: string
  readonly reason: string
  /** A room member it was handed to, by the user id the room's door knows them by; absent: the machine's owner. */
  readonly to?: string
  readonly startedAt: number
  readonly expiresAt: number
  readonly state: ArtifactHandoffState
  readonly closedAt?: number
  /** Who closed it: a person's device ('phone', 'console', 'desktop'), or 'clock', 'card', 'agent'. */
  readonly by?: string
}

export interface ArtifactHandoffsDeps {
  readonly file: string
  readonly now?: () => number
  readonly newId?: () => string
  readonly setTimer?: (fn: () => void, ms: number) => { cancel(): void }
  /** One opened: tell the person. (One still open after a restart is in the list the HITL box reads.) */
  readonly opened: (handoff: ArtifactHandoff) => void
  /** One closed, however: take the notices down. */
  readonly closed: (handoff: ArtifactHandoff) => void
}

export interface OpenInput {
  readonly artifactId: string
  readonly version: number
  readonly cardId: string
  readonly cardName: string
  readonly workspaceId: string
  readonly agentId: string
  readonly agentName: string
  readonly reason: string
  readonly to?: string
  readonly timeoutMs?: number
}

export interface ArtifactHandoffs {
  /** Opens one, or answers the open one this agent already has on the artifact. Throws when another agent's is open. */
  open(input: OpenInput): ArtifactHandoff
  /** Resolves when it closes, or when `signal` aborts (then as it stands). */
  wait(id: string, signal?: AbortSignal): Promise<ArtifactHandoff>
  get(id: string): ArtifactHandoff | null
  /**
   * A person hands the card back: the one open on it that is `theirs` (default: the one handed to
   * the machine's owner, which names nobody). False when none of theirs was open on it.
   */
  finish(cardId: string, outcome: 'done' | 'declined', by: string, theirs?: (handoff: ArtifactHandoff) => boolean): boolean
  /** The card or the artifact is gone: its handoff ends. */
  cardGone(cardId: string): void
  pending(): ArtifactHandoff[]
  /** The open ones as the HITL box lists browser handoffs (shared/browser-handoff.ts), with the artifact's facts. */
  listed(): Array<BrowserHandoff & { readonly artifactId: string; readonly version: number; readonly to?: string }>
}

export class HandoffBusyError extends Error {
  constructor(readonly holder: ArtifactHandoff) {
    super(`${holder.agentName} already handed this artifact to the person: ${holder.reason}`)
  }
}

/** A deadline asked for in seconds, clamped; the default when absent. */
export function handoffDeadlineMs(seconds: number | undefined): number {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return ARTIFACT_HANDOFF_DEFAULT_MS
  return Math.min(ARTIFACT_HANDOFF_MAX_MS, Math.max(ARTIFACT_HANDOFF_MIN_MS, Math.round(seconds * 1000)))
}

export function createArtifactHandoffs(deps: ArtifactHandoffsDeps): ArtifactHandoffs {
  const now = deps.now ?? Date.now
  const newId = deps.newId ?? (() => `h_${randomUUID().replace(/-/g, '').slice(0, 12)}`)
  const setTimer = deps.setTimer ?? ((fn, ms) => {
    const t = setTimeout(fn, ms)
    t.unref?.()
    return { cancel: () => clearTimeout(t) }
  })
  const waiters = new Map<string, Set<(h: ArtifactHandoff) => void>>()
  const timers = new Map<string, { cancel(): void }>()

  const read = (): ArtifactHandoff[] => {
    try {
      const raw = JSON.parse(readFileSync(deps.file, 'utf8')) as unknown
      return Array.isArray(raw) ? (raw as ArtifactHandoff[]).filter((h) => h && typeof h.id === 'string' && typeof h.cardId === 'string') : []
    } catch {
      return []
    }
  }
  let all = read()
  const save = (): void => {
    const cutoff = now() - CLOSED_KEPT_MS
    all = all.filter((h) => h.state === 'pending' || (h.closedAt ?? 0) >= cutoff)
    try {
      mkdirSync(path.dirname(deps.file), { recursive: true })
      writeFileAtomic(deps.file, JSON.stringify(all, null, 2))
    } catch (error) {
      console.error('[cookrew] artifact handoffs not saved:', error)
    }
  }

  const close = (id: string, state: Exclude<ArtifactHandoffState, 'pending'>, by: string): ArtifactHandoff | null => {
    const held = all.find((h) => h.id === id)
    if (!held || held.state !== 'pending') return null
    const closed: ArtifactHandoff = { ...held, state, by, closedAt: now() }
    all = all.map((h) => (h.id === id ? closed : h))
    save()
    timers.get(id)?.cancel()
    timers.delete(id)
    try {
      deps.closed(closed)
    } catch (error) {
      console.error('[cookrew] artifact handoff close:', error)
    }
    for (const wake of waiters.get(id) ?? []) wake(closed)
    waiters.delete(id)
    return closed
  }

  const arm = (h: ArtifactHandoff): void => {
    timers.get(h.id)?.cancel()
    timers.set(h.id, setTimer(() => void close(h.id, 'timeout', 'clock'), Math.max(0, h.expiresAt - now())))
  }

  // After a restart: what is past its deadline ends now, the rest waits on.
  for (const h of all.filter((x) => x.state === 'pending')) {
    if (h.expiresAt <= now()) close(h.id, 'timeout', 'clock')
    else arm(h)
  }

  const pending = (): ArtifactHandoff[] => all.filter((h) => h.state === 'pending').sort((a, b) => a.startedAt - b.startedAt)

  return {
    open(input) {
      const open = pending().filter((h) => h.artifactId === input.artifactId)
      const other = open.find((h) => h.agentId !== input.agentId)
      if (other) throw new HandoffBusyError(other)
      const held = open.find((h) => h.to === input.to)
      if (held) return held
      const startedAt = now()
      const handoff: ArtifactHandoff = {
        id: newId(),
        artifactId: input.artifactId,
        version: input.version,
        cardId: input.cardId,
        cardName: input.cardName,
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        agentName: input.agentName,
        reason: input.reason,
        ...(input.to ? { to: input.to } : {}),
        startedAt,
        expiresAt: startedAt + Math.min(ARTIFACT_HANDOFF_MAX_MS, input.timeoutMs ?? ARTIFACT_HANDOFF_DEFAULT_MS),
        state: 'pending'
      }
      all = [...all, handoff]
      save()
      arm(handoff)
      try {
        deps.opened(handoff)
      } catch (error) {
        console.error('[cookrew] artifact handoff open:', error)
      }
      return handoff
    },
    wait(id, signal) {
      const held = all.find((h) => h.id === id)
      if (!held) return Promise.reject(new Error(`No handoff ${JSON.stringify(id)}.`))
      if (held.state !== 'pending' || signal?.aborted) return Promise.resolve(held)
      return new Promise((resolve) => {
        const wake = (h: ArtifactHandoff): void => {
          signal?.removeEventListener('abort', abort)
          resolve(h)
        }
        const abort = (): void => {
          waiters.get(id)?.delete(wake)
          resolve(all.find((h) => h.id === id) ?? held)
        }
        signal?.addEventListener('abort', abort, { once: true })
        const set = waiters.get(id) ?? new Set()
        set.add(wake)
        waiters.set(id, set)
      })
    },
    get: (id) => all.find((h) => h.id === id) ?? null,
    finish(cardId, outcome, by, theirs = (h) => h.to === undefined) {
      const held = pending().find((h) => h.cardId === cardId && theirs(h))
      return held ? close(held.id, outcome === 'done' ? 'returned' : 'declined', by) !== null : false
    },
    cardGone(cardId) {
      for (const h of pending().filter((x) => x.cardId === cardId)) close(h.id, 'cancelled', 'card')
    },
    pending,
    listed: () => pending().map((h) => ({
      id: h.id,
      cardId: h.cardId,
      cardName: h.cardName,
      workspaceId: h.workspaceId,
      agentId: h.agentId,
      agentName: h.agentName,
      reason: h.reason,
      startedAt: h.startedAt,
      expiresAt: h.expiresAt,
      artifactId: h.artifactId,
      version: h.version,
      ...(h.to ? { to: h.to } : {})
    }))
  }
}
