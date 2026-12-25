import { detectLiveWork, type TurnRecord } from '../shared/turn'
import { menuHeldOnScreen } from '../shared/wait-choice'

/**
 * A STOP THAT IS LOOKED AT. The Esc a person's Stop is can go to something
 * else on the screen (an open menu, a half-drawn frame), and a key written is
 * not a turn stopped: the room was told "stopped it" either way. So the pane
 * and the agent's own file are read after it, and the answer is what they say.
 *
 *   stopped        the file closed that turn, or a live line seen before the
 *                  press is gone in two looks running with no menu up
 *   still_running  a live line is still there after every press
 *   unknown        the keys went in and nothing here can tell (a harness whose
 *                  spinner and file we cannot read)
 *   not_running    no turn was running, or no pane to write to: nothing was sent
 *
 * NEVER a second Esc without a live line: in a Claude at rest it opens the
 * rewind list. And none once another turn has begun: it would stop that one.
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
  /** The newest turn in the agent's own file. */
  lastTurn(terminalId: string): Pick<TurnRecord, 'uuid' | 'index' | 'startedAt' | 'endedAt' | 'final' | 'outcome'> | undefined
  /** When the tracked turn began; 0 with none. */
  turnBegan(terminalId: string): number
  sleep?(ms: number): Promise<void>
  now?(): number
}

const LOOK_MS = 350
/** How long each press is given before the next, and the last one before the answer. */
const PRESS_MS = [2_500, 2_500] as const
/** An interruption line may carry a moment a little before the press reached here. */
const FILE_SLACK_MS = 2_000

export function createTurnStopper(deps: StopDeps): (terminalId: string) => Promise<StopAnswer> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = deps.now ?? Date.now
  const inHand = new Map<string, Promise<StopAnswer>>()

  const stop = async (id: string): Promise<StopAnswer> => {
    const said = deps.running(id)
    if (said === false || !(await deps.ready(id))) return 'not_running'
    const turn = deps.lastTurn(id)
    const began = deps.turnBegan(id)
    const pressedAt = now()
    const first = await deps.screen(id)
    const wasLive = first !== null && detectLiveWork(first)
    // Nobody watches it (no herdr, and its mirror's tracking let go): the pane and the file say whether a turn runs.
    if (said === null && !wasLive && (turn === undefined || turn.final === true)) return 'not_running'
    const fileClosed = (): boolean => {
      const last = deps.lastTurn(id)
      if (last?.final !== true) return false
      if (last.outcome === 'interrupted' && last.endedAt >= pressedAt - FILE_SLACK_MS) return true
      return turn !== undefined && turn.final !== true && (last.uuid ?? last.index) === (turn.uuid ?? turn.index)
    }
    let live = wasLive
    let gone = 0
    for (const [press, ms] of PRESS_MS.entries()) {
      if (press > 0 && !live) {
        // Nothing to press at: only the file can still answer.
      } else if (!(await deps.press(id))) return press === 0 ? 'not_running' : 'still_running'
      for (const end = now() + ms; now() < end; ) {
        await sleep(LOOK_MS)
        if (fileClosed()) return 'stopped'
        const screen = await deps.screen(id)
        if (screen !== null) {
          live = detectLiveWork(screen)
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
