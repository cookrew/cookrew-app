/**
 * herdr's word on an agent, checked against the pane before the tracker hears it.
 *
 * herdr guesses a Claude pane's state from its screen whenever Claude's own
 * hooks are not holding it, and it reads the `/model` picker as working, then
 * as a question (a numbered menu). A mirrorless card shows herdr's word as-is,
 * so the picker painted working → waiting → working → done over a command that
 * ran no turn (status eval r5, phone, 2 of 3 tries); a tracked agent took the
 * "blocked" as a missed question (healBlocked).
 *
 * So a positive phase is applied only once the pane has been read and does not
 * show the agent's own UI for a slash command (uiCommandOpen). While that
 * refusal holds and herdr keeps saying the same thing, the pane is read again
 * every RECHECK_MS: herdr pushes only on a change, so a refusal taken in the
 * instant before a real prompt's echo landed would otherwise stick.
 *
 * A pane that cannot be read leaves herdr's word standing, and a null (idle,
 * done, gone) passes at once, unless the agent's own file has not closed the
 * turn (`turnOpen`). HERDR GOING QUIET OVER AN OPEN TURN says nothing by itself
 * (owner, 2026-11-05: a running agent read DONE after a restart), so the pane
 * decides: a live spinner holds the agent working, and a question on the pane
 * keeps it waiting with its choices. Recheck while either is visible. The file
 * alone never holds a phase: Claude writes no marker for an interrupted turn.
 *
 * WAITING, the pane is the only place a mirrorless card can read the menu from
 * (shared/wait-choice.ts), so it is handed on (`menu`), and read again while
 * the word holds: a first read may catch a menu half drawn, and an answer given
 * through a mirror since gone leaves the next question up with no word from herdr.
 */
import { isLiveStatus, parseAgentGlance, uiCommandOpen, type TurnPhase } from '../shared/turn'
import { menuAsksOnScreen } from '../shared/wait-choice'

const RECHECK_MS = 2000
/** A picker left open for minutes is not worth a pane read every 2 s forever. */
const MAX_RECHECKS = 150
/** A menu settling just after herdr's word, then the pace of the watch, for half an hour of one word. */
const MENU_SETTLE_MS = 1500
const MENU_WATCH_MS = 6000
const MAX_MENU_READS = 300
/** The pace of a hold over herdr's silence, and how long a spinner alone is believed. */
const HOLD_MS = 6000
const MAX_HOLD_READS = 150
const MAX_CAPTURE_RETRIES = 3
/** The word for herdr's silence over an open turn: its sweep repeats it every 30 s. */
const QUIET = 'quiet'
/** The word for a resting pane already looked at: the sweep's repeats read nothing. */
const REST = 'rest'

const asks = (rows: string): boolean => menuAsksOnScreen(rows) && !uiCommandOpen(rows)

/** The rule TurnTracker.poll trusts over a stuck word: a live status above the box. */
const spinnerOn = (screen: string): boolean => {
  const status = parseAgentGlance(screen).status
  return status !== null && isLiveStatus(status)
}

export interface BackendPhaseGateDeps {
  /** The pane's recent text, or null when it cannot be read. */
  read: (terminalId: string) => Promise<string | null>
  /** Physical rows preserve question menu alignment. Defaults to read. */
  readRows?: (terminalId: string) => Promise<string | null>
  /** herdr's current word for the terminal, as a phase (null = nothing to show). */
  current: (terminalId: string) => TurnPhase | null
  /** Hand the checked phase on (TurnTracker.observeBackendPhase). */
  apply: (terminalId: string, phase: TurnPhase | null, agent: boolean) => void
  /** Read the menu of a terminal waiting on the human. */
  menu?: (terminalId: string, rows?: string) => Promise<void>
  /** The agent's own file has not closed its last turn (TurnTracker.turnOpen). Asked on every sweep: must be cheap. */
  turnOpen?: (terminalId: string) => boolean
  /**
   * herdr names a live agent pane at rest (idle/done). Its detector can be wrong
   * about a question it cannot read, so such a pane is looked at once. Cheap.
   */
  resting?: (terminalId: string) => boolean
  schedule?: (run: () => void, ms: number) => unknown
  cancel?: (handle: unknown) => void
}

export interface BackendPhaseGate {
  observe: (terminalId: string, phase: TurnPhase | null, agent: boolean) => void
  /** Retract the phase and invalidate reads when the pane is being retired. */
  forget: (terminalId: string, agent: boolean) => void
}

export function createBackendPhaseGate(deps: BackendPhaseGateDeps): BackendPhaseGate {
  const schedule = deps.schedule ?? ((run, ms) => setTimeout(run, ms))
  const cancel = deps.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  /** A number per observation, never reused, so a read that lands late is dropped. */
  const seq = new Map<string, number>()
  let observed = 0
  const timers = new Map<string, unknown>()
  /** The last word seen per terminal: the oracle sweep repeats it, and a repeat is no news. */
  const last = new Map<string, string>()
  /** A question proved by the pane, independent of herdr's word or the file watcher. */
  const questions = new Set<string>()

  const clearTimer = (terminalId: string): void => {
    const timer = timers.get(terminalId)
    if (timer === undefined) return
    cancel(timer)
    timers.delete(terminalId)
  }

  const refreshMenu = async (terminalId: string, mine: number, screen?: string | null): Promise<void> => {
    // The check just read this pane; use its frame rather than a second, newer one.
    const rows = screen ?? (deps.readRows ? await deps.readRows(terminalId) : await deps.read(terminalId))
    if (seq.get(terminalId) !== mine || rows === null) return
    if (asks(rows)) questions.add(terminalId)
    else questions.delete(terminalId)
    await deps.menu?.(terminalId, rows)
  }

  /** Read the waiting pane again, as long as the same word holds. */
  const watchMenu = (terminalId: string, mine: number, ms: number, reads = 0): void => {
    timers.set(
      terminalId,
      schedule(() => {
        timers.delete(terminalId)
        if (seq.get(terminalId) !== mine || deps.current(terminalId) !== 'waiting') return
        const next = (): void => {
          if (seq.get(terminalId) === mine && reads < MAX_MENU_READS) watchMenu(terminalId, mine, MENU_WATCH_MS, reads + 1)
        }
        void refreshMenu(terminalId, mine).then(next, next)
      }, ms)
    )
  }

  const forget = (terminalId: string, agent: boolean): void => {
    clearTimer(terminalId)
    seq.delete(terminalId)
    last.delete(terminalId)
    questions.delete(terminalId)
    deps.apply(terminalId, null, agent)
  }

  /** Recheck the pane while it still shows a question or a running turn. */
  const hold = (terminalId: string, agent: boolean, mine: number, state = { spinnerReads: 0, misses: 0, settling: false, rechecked: false }): void => {
    const fresh = (): boolean => seq.get(terminalId) === mine
    const canRead = (): boolean => questions.has(terminalId) || deps.turnOpen?.(terminalId) === true
    const next = (nextState: typeof state, ms = HOLD_MS): void => {
      timers.set(terminalId, schedule(() => {
        timers.delete(terminalId)
        if (!fresh()) return
        if (canRead()) hold(terminalId, agent, mine, nextState)
        else forget(terminalId, agent)
      }, ms))
    }
    const missed = (): void => {
      if (!fresh()) return
      if (state.misses < MAX_CAPTURE_RETRIES && canRead()) next({ ...state, misses: state.misses + 1 })
      else forget(terminalId, agent)
    }
    const checkScreen = async (): Promise<void> => {
      const rows = await (deps.readRows ?? deps.read)(terminalId)
      if (!fresh()) return
      if (rows === null) return missed()
      if (canRead() && asks(rows)) {
        questions.add(terminalId)
        deps.apply(terminalId, 'waiting', agent)
        void deps.menu?.(terminalId, rows).catch(() => undefined)
        next({ spinnerReads: 0, misses: 0, settling: false, rechecked: false })
        return
      }
      const screen = deps.readRows ? await deps.read(terminalId) : rows
      if (!fresh()) return
      if (screen === null) return missed()
      if (deps.turnOpen?.(terminalId) && state.spinnerReads < MAX_HOLD_READS && spinnerOn(screen)) {
        questions.delete(terminalId)
        deps.apply(terminalId, 'thinking', agent)
        next({ spinnerReads: state.spinnerReads + 1, misses: 0, settling: false, rechecked: false })
        return
      }
      // A confirmed question may be caught mid-redraw. Keep it for one more
      // read that needs nobody else to hold that pane open.
      if (questions.has(terminalId)) {
        if (state.rechecked) {
          questions.delete(terminalId)
          deps.apply(terminalId, null, agent)
          return
        }
        deps.apply(terminalId, 'waiting', agent)
        next({ ...state, misses: 0, rechecked: true }, MENU_SETTLE_MS)
        return
      }
      questions.delete(terminalId)
      deps.apply(terminalId, null, agent)
      // Herdr can go idle between clearing the spinner and drawing the menu.
      if (!state.settling && deps.turnOpen?.(terminalId)) next({ ...state, misses: 0, settling: true, rechecked: false }, MENU_SETTLE_MS)
    }
    void checkScreen().catch(missed)
  }

  const check = (terminalId: string, phase: TurnPhase, agent: boolean, mine: number, tries = 0): void => {
    void deps.read(terminalId).then(
      (screen) => {
        if (seq.get(terminalId) !== mine) return
        if (screen === null || !uiCommandOpen(screen)) {
          deps.apply(terminalId, phase, agent)
          if (phase === 'waiting' && deps.menu) {
            // The unwrapped read cannot show a menu; refreshMenu takes the rows itself.
            void refreshMenu(terminalId, mine, deps.readRows ? undefined : screen).catch(() => undefined)
            watchMenu(terminalId, mine, MENU_SETTLE_MS)
          }
          return
        }
        deps.apply(terminalId, null, agent)
        if (tries >= MAX_RECHECKS) return
        timers.set(
          terminalId,
          schedule(() => {
            timers.delete(terminalId)
            if (seq.get(terminalId) !== mine || deps.current(terminalId) !== phase) return
            check(terminalId, phase, agent, mine, tries + 1)
          }, RECHECK_MS)
        )
      },
      () => {
        if (seq.get(terminalId) === mine) deps.apply(terminalId, phase, agent)
      }
    )
  }

  /** One resting pane read at a time: a restart finds every idle agent at once. */
  let probes: Promise<void> = Promise.resolve()

  /**
   * HERDR AT REST OVER A QUESTION IT CANNOT READ (owner, 2026-12-20): on a
   * narrow pane Claude shortens the question footer to "enter to select · esc
   * to cancel", herdr's blocked rule wants "to navigate", and it says done.
   * With no open turn on file (a restart, a drained watch) nothing else looked,
   * and the card rested into offline with the question up. Look once; a
   * question found is held like any confirmed one.
   */
  const probeRest = (terminalId: string, agent: boolean, mine: number): void => {
    clearTimer(terminalId)
    const look = async (): Promise<void> => {
      if (seq.get(terminalId) !== mine) return
      const rows = await (deps.readRows ?? deps.read)(terminalId)
      if (seq.get(terminalId) !== mine) return
      if (rows === null || !asks(rows)) {
        deps.apply(terminalId, null, agent)
        return
      }
      questions.add(terminalId)
      last.set(terminalId, QUIET)
      deps.apply(terminalId, 'waiting', agent)
      void deps.menu?.(terminalId, rows).catch(() => undefined)
      hold(terminalId, agent, mine)
    }
    probes = probes.then(look, look).catch(() => undefined)
  }

  return {
    observe: (terminalId, phase, agent) => {
      // A confirmed question can outlast the file watcher and herdr's blocked word.
      // Quiet over an open turn: a hold or a rest covers the sweep's repeats.
      if (phase === null && agent && (questions.has(terminalId) || deps.turnOpen?.(terminalId))) {
        if (last.get(terminalId) === QUIET) return
        last.set(terminalId, QUIET)
        clearTimer(terminalId)
        observed += 1
        seq.set(terminalId, observed)
        hold(terminalId, agent, observed)
        return
      }
      if (phase === null && agent && deps.resting?.(terminalId)) {
        if (last.get(terminalId) === REST) return
        last.set(terminalId, REST)
        observed += 1
        seq.set(terminalId, observed)
        probeRest(terminalId, agent, observed)
        return
      }
      // A retraction passes at once and forgets the terminal: a read still in
      // flight finds no sequence and is dropped, and nothing outlives a card.
      if (phase === null) {
        forget(terminalId, agent)
        return
      }
      // The same word again is no news: a check in flight or a re-read timer
      // already covers it.
      const word = `${phase}|${agent}`
      if (last.get(terminalId) === word) return
      last.set(terminalId, word)
      clearTimer(terminalId)
      observed += 1
      const mine = observed
      seq.set(terminalId, mine)
      // A tracked agent is checked too: a detach hands the stored phase to a
      // card with no mirror, so nothing unchecked may be stored.
      if (!agent) {
        deps.apply(terminalId, phase, agent)
        return
      }
      check(terminalId, phase, agent, mine)
    },
    forget
  }
}
