// terminal.booted — spawn → the agent is ACTUALLY there.
//
// WHY THIS METRIC WAS SKIPPED THE FIRST TIME
// ------------------------------------------
// The p95/p98 program shipped turn.completed and workspace.switched and
// consciously left this one out, because the only ready signal on offer was
// the fork-quiescence probe: wait for the pane to stop painting, give up after
// 25s. Both halves are unusable for a latency metric. Quiescence measures when
// an agent stopped talking, not when it became reachable — on a REATTACH it
// measures how long the previous conversation happens to stay quiet. And a
// give-up would have entered the log as a real 25000ms sample, inventing a P98
// tail out of a timeout. A fabricated tail is worse than no metric, because the
// panel gives you no way to tell them apart.
//
// THE SIGNAL USED INSTEAD
// -----------------------
// herdr tracks agent lifecycle for the panes it hosts, and the status feed
// says every state of it within a beat (see herdr-agent-status.ts). A freshly
// created pane has no agent state at all — Cookrew's own report-agent writes
// `unknown`, then releases authority so herdr's detector takes over. The
// detector cannot see an agent until one is running and painting, so the FIRST
// known state herdr reports for a new pane — idle, working, blocked or done,
// any of them — is the moment the agent exists. That is the ready signal:
// herdr's own word, a quarter of a second late at most, and produced by the
// thing being measured rather than inferred from silence.
//
// WHAT IS DELIBERATELY NOT RECORDED
// ---------------------------------
//   reattach — an existing pane is handed back, not booted. The backend says
//              so as it brings the session up, and the sample opened at the
//              spawn is dropped (spawned → paneFound).
//   timeout  — the window closes and the sample is DROPPED. No event, no
//              duration, no row. The absence of a sample is the honest report.
//   exit     — a terminal that dies before it is ready never booted.
//
// Every one of those is silence rather than a number, which is the whole
// discipline this module exists to hold.

import { EventEmitter } from 'node:events'

/** One measured boot, ready to enter the log through the store choke-point. */
export interface BootSample {
  terminalId: string
  durationMs: number
}

export interface BootLatencyOptions {
  /**
   * How long a pending boot may wait for its ready signal before the sample is
   * abandoned.
   *
   * Short on purpose. The spawn path is synchronous up to the point where the
   * agent process has been exec'd, so a real ready signal lands within a beat
   * of it. A generous window would not catch slower boots so much as it would
   * catch the WRONG transition: a pane whose detector never fires would sit
   * pending until the user's first prompt flipped it to `working`, and the log
   * would then call "time until a human typed something" a boot latency.
   */
  timeoutMs?: number
  /** Injected for tests; the real clock otherwise. */
  now?: () => number
}

interface Pending {
  terminalId: string
  startedAt: number
  timer: NodeJS.Timeout
  /** False while nobody has said that this spawn made its pane: see `spawned`. */
  cold: boolean
}

const DEFAULT_TIMEOUT_MS = 15_000

/**
 * Pending cold boots, keyed by multiplexer session name — which is what the
 * status feed reports, and the only identity the two ends share.
 *
 * Emits 'booted' with a BootSample. Emits nothing else, ever: there is no
 * 'timeout' or 'failed' event, because a consumer that heard one would be
 * tempted to record it.
 */
export class BootLatency extends EventEmitter {
  private readonly pending = new Map<string, Pending>()
  private readonly timeoutMs: number
  private readonly now: () => number

  constructor(options: BootLatencyOptions = {}) {
    super()
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.now = options.now ?? Date.now
  }

  /** Terminals currently being timed — for tests and leak checks. */
  get pendingCount(): number {
    return this.pending.size
  }

  /**
   * Start the clock for a COLD spawn. The caller owns that judgement: this has
   * no way to tell a new pane from a reattached one, and guessing would be
   * exactly the failure the module exists to avoid.
   */
  begin(sessionName: string, terminalId: string): void {
    this.open(sessionName, terminalId, true)
  }

  /**
   * Start the clock for a spawn nobody can judge yet. Whether the pane was
   * already there is the backend's to say, and it finds out as it brings the
   * session up, beside the main thread: `paneFound` passes its word on. Asking
   * the multiplexer here instead was one `pane list` child on the main thread
   * before every boot and wake.
   *
   * Until that word the sample is only held. A state reported in the meantime
   * is the state of a pane that was there before this spawn: it drops the
   * sample, it never closes it. The clock runs from here all the same, because
   * the spawn is where a boot starts.
   */
  spawned(sessionName: string, terminalId: string): void {
    this.open(sessionName, terminalId, false)
  }

  /**
   * The backend's word on a spawn: did its pane exist before it? One that did
   * is a REATTACH, or a husk about to get a new agent, and is never a sample.
   * One the spawn made is a cold boot, timed from the spawn.
   */
  paneFound(sessionName: string, existed: boolean): void {
    const entry = this.pending.get(sessionName)
    if (!entry) return
    if (existed) this.forget(sessionName, entry)
    else if (!entry.cold) this.pending.set(sessionName, { ...entry, cold: true })
  }

  private open(sessionName: string, terminalId: string, cold: boolean): void {
    // A second begin for the same session is a second boot (killed and
    // respawned in the same breath). The earlier sample is abandoned rather
    // than resolved by whatever the new pane does.
    this.cancel(sessionName)
    const timer = setTimeout(() => {
      // Drop it. NOT a sample of `timeoutMs` — see the header.
      this.pending.delete(sessionName)
    }, this.timeoutMs)
    // Never hold the app open for a boot nobody is waiting on.
    timer.unref?.()
    this.pending.set(sessionName, { terminalId, startedAt: this.now(), timer, cold })
  }

  /**
   * The agent is there. Emits at most once per begin(); a session with no
   * pending boot is a reattach, an unrelated pane, or a status change long
   * after the window closed — all of them silence.
   */
  ready(sessionName: string): void {
    const entry = this.pending.get(sessionName)
    if (!entry) return
    this.forget(sessionName, entry)
    // Said before the backend called the pane new: it was there already, and
    // what it reports is not this boot.
    if (!entry.cold) return
    const durationMs = this.now() - entry.startedAt
    // A clock that went backwards produces no event rather than a duration the
    // percentile math would have to defend itself against.
    if (!Number.isFinite(durationMs) || durationMs < 0) return
    this.emit('booted', { terminalId: entry.terminalId, durationMs } satisfies BootSample)
  }

  /** Abandon a pending boot — the terminal died, or is being torn down. */
  cancel(sessionName: string): void {
    const entry = this.pending.get(sessionName)
    if (entry) this.forget(sessionName, entry)
  }

  /** Abandon everything (app quit). */
  cancelAll(): void {
    for (const [name, entry] of this.pending) this.forget(name, entry)
  }

  private forget(sessionName: string, entry: Pending): void {
    clearTimeout(entry.timer)
    this.pending.delete(sessionName)
  }
}
