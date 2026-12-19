import type { TerminalSession } from './terminal-session'

/**
 * TERMINALS FROM AN EARLIER LOGIN, RECOVERED (owner 2026-12-19, after 12-18:
 * WindowServer hung in the GPU driver, macOS started a new login, and the
 * herdr server kept every agent in the dead one for over forty minutes — no
 * host name resolved, no keychain, "No user exists for uid 501").
 *
 * The only cure is a herdr server started in this login (terminal-session.ts).
 * Cookrew starts one itself: it stops the old server and the supervisor
 * (herdr-host-multiplexer.ts · startSupervisor) brings a new one up from this
 * process within a tick. Stopping ends every pane, so it waits until no agent
 * is mid-turn; an idle agent loses nothing, it resumes its session the next
 * time it is reached. The owner can restart at once from the notice.
 *
 * A Cookrew that itself predates this login would start the new server in the
 * dead login too: it does nothing and says so (app-old) — reopening Cookrew is
 * the cure there.
 */

export type RecoveryState = 'none' | 'waiting' | 'restarting' | 'app-old'

export interface TerminalRecovery extends TerminalSession {
  recovery: RecoveryState
  /** Agents mid-turn that hold the restart back; null when not asked or not known. */
  busy: number | null
}

export interface StaleRecoveryDeps {
  read(): Promise<TerminalSession>
  /** When this process started. */
  appStartedAt: number
  /** Agents mid-turn in the terminals; null when it cannot tell. */
  working(): Promise<number | null>
  /** Stop the herdr server; the supervisor starts it again in this login. */
  stop(): void
  /** The next read asks again. */
  forget(): void
  now(): number
}

/** How long a stopped server is left to the supervisor before it is tried again. */
export const RESTART_GRACE_MS = 2 * 60_000

export interface StaleRecovery {
  /** Read, and restart when it is safe. */
  check(): Promise<TerminalRecovery>
  /** Restart now, mid-turn agents or not (the notice's button). */
  restartNow(): Promise<TerminalRecovery>
}

export function createStaleRecovery(deps: StaleRecoveryDeps): StaleRecovery {
  let stopped: { server: number | null; at: number } | null = null
  let running: Promise<TerminalRecovery> | null = null

  const decide = async (force: boolean): Promise<TerminalRecovery> => {
    const session = await deps.read()
    const say = (recovery: RecoveryState, busy: number | null = null): TerminalRecovery => ({ ...session, recovery, busy })
    if (!session.stale) return say('none')
    if (session.loginAt !== null && deps.appStartedAt < session.loginAt) return say('app-old')
    if (stopped !== null && stopped.server === session.serverStartedAt && deps.now() - stopped.at < RESTART_GRACE_MS) return say('restarting')
    const busy = await deps.working()
    if (!force && busy !== 0) return say('waiting', busy)
    deps.stop()
    stopped = { server: session.serverStartedAt, at: deps.now() }
    deps.forget()
    console.error(`[cookrew] herdr server from an earlier login stopped (${busy ?? 'unknown'} agents mid-turn${force ? ', asked by the owner' : ''}); the supervisor starts it in this login`)
    return say('restarting', busy)
  }

  // One at a time: two reads must never stop the server twice.
  const once = (force: boolean): Promise<TerminalRecovery> => {
    const next = (running ?? Promise.resolve()).catch(() => undefined).then(() => decide(force))
    running = next
    return next.finally(() => {
      if (running === next) running = null
    })
  }

  return { check: () => once(false), restartNow: () => once(true) }
}
