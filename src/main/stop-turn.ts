import { liveStatusOn, type TurnRecord } from '../shared/turn'
import { menuHeldOnScreen } from '../shared/wait-choice'

/**
 * A STOP THAT IS LOOKED AT. The Esc a person's Stop is can go to something
 * else on the screen (an open menu, a half-drawn frame), and a key written is
 * not a turn stopped: the room was told "stopped it" either way. So the pane
 * and the agent's own file are read after it, and the answer is what they say.
 *
 *   stopped        the file closed that turn, or a live line seen before the
 *                  press is gone in two looks running with no menu up
 *   still_running  a live line is still there after every press, or the key could not be sent to an agent that runs
 *   unknown        the keys went in and nothing here can tell (a harness whose
 *                  spinner and file we cannot read)
 *   not_running    no turn was running: nothing was sent
 *
 * NEVER a second Esc without a live line: in a Claude at rest it opens the
 * rewind list. And none once another turn has begun: it would stop that one.
 * A message waiting in Claude's own queue begins one by itself as the first Esc
 * lands, typed by nobody, so the agent's file says it, by the turn's identity.
 */
export type StopAnswer = 'stopped' | 'still_running' | 'unknown' | 'not_running'

export interface StopDeps {
  /** A turn is running or waits on a person, by the tracker's word or herdr's; null when neither has one. */
  running(terminalId: string): boolean | null
  /** Ready to be typed into; an agent running with no mirror gets one, a sleeping one is never started. */
  ready(terminalId: string): Promise<boolean>
  /** The screen as it stands; null when it cannot be read. */
  screen(terminalId: string): Promise<string | null>
  /** One Esc; false when it was refused. */
  press(terminalId: string): Promise<boolean>
  /** The turns in the agent's own file, oldest first. */
  turns(terminalId: string): readonly StopTurn[]
  /** Take in what the file holds this moment: it is read every 2 s, a press apart. */
  readNow?(terminalId: string): void
  /** When the tracked turn began; 0 with none. */
  turnBegan(terminalId: string): number
  sleep?(ms: number): Promise<void>
  now?(): number
}

export type StopTurn = Pick<TurnRecord, 'index' | 'startedAt' | 'endedAt' | 'final' | 'outcome'>

const sameTurn = (a: StopTurn, b: StopTurn): boolean => a.index === b.index && a.startedAt === b.startedAt

/**
 * What one press writes. A harness takes one Esc for "stop". Cookrew's own host (cli/cookrew-acp.mjs) stops a turn on
 * two inside its ESC_GAP_MS, 800 ms, and one alone only arms it: presses PRESS_MS apart never stopped a hosted agent.
 * Two in one write are two keys to its reader, 40 ms apart (cli/host/keys.mjs).
 */
export const stopKeys = (hosted: boolean): string => (hosted ? '\u001b\u001b' : '\u001b')

const LOOK_MS = 350
/** How long each press is given before the next. */
const PRESS_MS = [2_500, 2_500] as const
/**
 * A live line after every press is looked at this much longer, with no more keys, before the person is told it
 * runs on: on a busy computer Claude took the first Esc 5.1 s after it (2026-12-25, a load of 70), and the
 * answer was "still running" of a turn that had stopped.
 */
const LAST_LOOK_MS = 4_000
/** An interruption line may carry a moment a little before the press reached here. */
const FILE_SLACK_MS = 2_000

export function createTurnStopper(deps: StopDeps): (terminalId: string) => Promise<StopAnswer> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = deps.now ?? Date.now
  const inHand = new Map<string, Promise<StopAnswer>>()

  const stop = async (id: string): Promise<StopAnswer> => {
    const said = deps.running(id)
    if (said === false) return 'not_running'
    // Known to run, and no pane to write to now: nothing was sent, and it was not stopped either.
    if (!(await deps.ready(id))) return said === true ? 'still_running' : 'not_running'
    const turn = deps.turns(id).at(-1)
    const began = deps.turnBegan(id)
    const pressedAt = now()
    const first = await deps.screen(id)
    const wasLive = first !== null && liveStatusOn(first)
    // Nobody watches it (no herdr, and its mirror's tracking let go): the pane and the file say whether a turn runs.
    if (said === null && !wasLive && (turn === undefined || turn.final === true)) return 'not_running'
    /** What the file says became of the turn; null while it says nothing. */
    const filed = (): StopAnswer | null => {
      const now = deps.turns(id)
      const last = now.at(-1)
      if (last === undefined) return null
      if (last.outcome === 'interrupted' && last.endedAt >= pressedAt - FILE_SLACK_MS) return 'stopped'
      if (turn === undefined || turn.final === true) return null // the file had not begun it yet
      if (sameTurn(last, turn)) return last.final === true ? 'stopped' : null
      return now.findLast((one) => sameTurn(one, turn))?.outcome === 'interrupted' ? 'stopped' : 'unknown'
    }
    let live = wasLive
    let gone = 0
    for (const [press, ms] of [...PRESS_MS, LAST_LOOK_MS].entries()) {
      const last = press === PRESS_MS.length
      if (last && !live) break
      if (press > 0) {
        deps.readNow?.(id)
        const over = filed()
        if (over !== null) return over
      }
      if (last || (press > 0 && !live)) {
        // Nothing more to press, or nothing to press at: only the file and the pane can still answer.
      } else if (!(await deps.press(id))) return 'still_running' // refused: a message was going in, for one
      for (const end = now() + ms; now() < end; ) {
        await sleep(LOOK_MS)
        if (last) deps.readNow?.(id)
        const over = filed()
        if (over !== null) return over
        const screen = await deps.screen(id)
        if (screen !== null) {
          live = liveStatusOn(screen)
          gone = live || menuHeldOnScreen(screen) ? 0 : gone + 1
          if (wasLive && gone >= 2) return 'stopped'
        }
        // The next prompt went in: what runs now is not what was to be stopped.
        const at = deps.turnBegan(id)
        if (began !== 0 && at !== 0 && at !== began) return 'unknown'
      }
    }
    return live ? 'still_running' : 'unknown'
  }

  return (id) => {
    const held = inHand.get(id)
    if (held) return held // a second press on Stop asks the same question
    const mine = stop(id).finally(() => inHand.delete(id))
    inHand.set(id, mine)
    return mine
  }
}

/** What a person is told when a Stop did not stop it. */
export const STILL_RUNNING = 'Still running: it did not take the stop. Press Stop again.'
