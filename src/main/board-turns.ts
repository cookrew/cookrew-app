// THE BOARD KEPT FROM EACH CARD'S TURNS (owner 2026-12-05: "pin住后的artifact
// 监控agents思考状态并理成todo，放进note.cookrew"). The board prompt
// (todo-board.ts) only reaches Claude and Codex, and an agent can forget it.
// Cookrew knows every card's turn whatever its harness, so it keeps one line
// per turn on the agent's behalf:
//
// - a turn starts: after CLAIM_DELAY_MS, unless the agent already holds a line
//   of its own (it reported itself), the turn's prompt, distilled to one line
//   and scrubbed, is added and held in the agent's name;
// - the agent waits on the owner: its line is marked waiting, and back to
//   doing when the turn goes on;
// - the turn ends: a line Cookrew added is done, with the reply's first line as
//   its result; a line the agent added is left to the agent.
//
// A turn shorter than CLAIM_DELAY_MS leaves nothing. A card known only by
// detection (no terminal attached) counts too, its ends and waits once they
// hold SETTLE_MS. Every board call is best effort: a board that is down costs
// the board its line, never the turn.

import type { TerminalActivity, TurnPhase } from '../shared/turn'
import { boardName } from './todo-board'

export const CLAIM_DELAY_MS = 3_000
/**
 * How long a DETECTED end or wait (a card no terminal of Cookrew's is attached
 * to: herdr's or the pane's guess, `mirrorless`) must hold before it counts. A
 * detector that flaps thinking -> idle -> thinking is one turn, not two.
 */
export const SETTLE_MS = 8_000
const MAX_LINE = 120

/**
 * A turn the board must not turn into a task: a background command finishing,
 * a task notification or a system notice wakes the agent, but nobody asked it
 * to do a task (owner 12-07: the board mirrors the tasks that are running).
 */
const HOUSEKEEPING = /^(?:Background command\b|<task-notification>|\[Notification\]|\[Image\b|\[system\]|Caveat:)/i

export const isHousekeeping = (text: string | null | undefined): boolean => !!text && HOUSEKEEPING.test(text.trim())

export type TurnStep = 'start' | 'wait' | 'resume' | 'end'

const LIVE: ReadonlySet<TurnPhase> = new Set<TurnPhase>(['thinking', 'waiting'])

/** What a phase change means for the board; null when it means nothing. */
export function turnStep(prev: TurnPhase | null, next: TurnPhase): TurnStep | null {
  const was = prev !== null && LIVE.has(prev)
  if (!was && LIVE.has(next)) return 'start'
  if (was && !LIVE.has(next)) return 'end'
  if (prev === 'thinking' && next === 'waiting') return 'wait'
  if (prev === 'waiting' && next === 'thinking') return 'resume'
  return null
}

/** A prompt or a reply as one line the board may show: no paths, hosts, addresses or tokens. */
export function boardLine(text: string | null | undefined, max = MAX_LINE): string | null {
  if (!text) return null
  const first = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith('[') && !l.startsWith('```'))
  if (!first) return null
  const clean = first
    .replace(/\bhttps?:\/\/\S+/gi, '<link>')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
    .replace(/(^|[\s('"`])(~|\.{0,2})?\/[\w.@~-]+(\/[\w.@~-]*)+/g, '$1<path>')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '<token>')
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '<host>')
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return null
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

export interface BoardLineView {
  readonly id: string
  readonly claim: string | null
  readonly status: string
  readonly lane: string
  /** 'cookrew' while the line is still the one Cookrew added; null once the agent took it over. */
  readonly via?: string | null
}

export interface BoardOpResult {
  readonly ok: boolean
  readonly msg: string
  readonly line: string | null
}

export interface BoardTurnsDeps {
  /** The card's board document and its name there; null when the board is off or the card is no agent. */
  cardOf(terminalId: string): { readonly url: string; readonly name: string } | null
  /** One command, as the page's inputs take it (note-site/board.mjs · applyOp). */
  post(url: string, op: { input: string; value: string; via: 'cookrew' }): Promise<BoardOpResult>
  lines(url: string): Promise<readonly BoardLineView[]>
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  log?(message: string): void
}

interface Turn {
  url: string
  name: string
  prompt: string | null
  title: string | null
  waiting: boolean
  line: string | null
  /** Cookrew added the line, so Cookrew finishes it. */
  own: boolean
  /** Cookrew marked the agent's own line waiting, so Cookrew takes the mark off. */
  marked: boolean
  timer: unknown
  ended: boolean
  /** What the turn ended on, kept for a line still being added when it ended. */
  reply: string | null
  finished: boolean
}

/** One line per turn, per card, on the workspace's board. */
export class BoardTurns {
  private readonly phases = new Map<string, TurnPhase>()
  private readonly turns = new Map<string, Turn>()
  /** A detected end or wait not yet settled, per card. */
  private readonly unsettled = new Map<string, { step: 'end' | 'wait'; timer: unknown }>()

  constructor(private readonly deps: BoardTurnsDeps) {}

  onActivity(a: TerminalActivity): void {
    // Every agent, attached or not: a card nobody opened since launch is known
    // only by what is detected of it (mirrorless), and it is most of a fleet.
    // Its ends and waits settle first (SETTLE_MS); its starts wait CLAIM_DELAY_MS anyway.
    if (!a.agent) return
    const prev = this.phases.get(a.terminalId) ?? null
    this.phases.set(a.terminalId, a.phase)
    const turn = this.turns.get(a.terminalId)
    if (turn) {
      // Sous's title lands after the turn starts; the prompt echo can too. When
      // the task's own words change, the line changes with them (continuous
      // mirror): the agent may run for a while under a later title.
      const before = turn.title
      turn.title = a.title ?? turn.title
      turn.prompt = turn.prompt ?? a.prompt
      if (turn.line && turn.own && a.title && a.title !== before && !isHousekeeping(a.title)) {
        const text = boardLine(a.title)
        if (text) void this.op(turn, `edit ${text}`)
      }
    }
    const step = turnStep(prev, a.phase)
    const held = this.unsettled.get(a.terminalId)
    if (held && step !== null) {
      this.deps.clearTimer(held.timer)
      this.unsettled.delete(a.terminalId)
      // Back before it settled: a flap, and nothing happened.
      if ((held.step === 'end' && step === 'start') || (held.step === 'wait' && step === 'resume')) return
    }
    if (a.mirrorless && (step === 'end' || step === 'wait')) {
      const id = a.terminalId
      const reply = a.reply
      const timer = this.deps.setTimer(() => {
        this.unsettled.delete(id)
        if (step === 'end') this.end(id, reply)
        else this.setWaiting(id, true)
      }, SETTLE_MS)
      this.unsettled.set(id, { step, timer })
      return
    }
    switch (step) {
      case 'start':
        return this.start(a)
      case 'wait':
        return this.setWaiting(a.terminalId, true)
      case 'resume':
        return this.setWaiting(a.terminalId, false)
      case 'end':
        return this.end(a.terminalId, a.reply)
      default:
        return
    }
  }

  /** A card that went away: its turn ends with nothing more said. */
  forget(terminalId: string): void {
    this.phases.delete(terminalId)
    const held = this.unsettled.get(terminalId)
    if (held) this.deps.clearTimer(held.timer)
    this.unsettled.delete(terminalId)
    this.end(terminalId, null)
  }

  private start(a: TerminalActivity): void {
    this.end(a.terminalId, null)
    const card = this.deps.cardOf(a.terminalId)
    if (!card) return
    const turn: Turn = {
      url: card.url,
      name: boardName(card.name),
      prompt: a.prompt,
      title: a.title,
      waiting: a.phase === 'waiting',
      line: null,
      own: false,
      marked: false,
      timer: null,
      ended: false,
      reply: null,
      finished: false
    }
    turn.timer = this.deps.setTimer(() => void this.claim(turn), CLAIM_DELAY_MS)
    this.turns.set(a.terminalId, turn)
  }

  private async claim(turn: Turn): Promise<void> {
    turn.timer = null
    if (turn.ended) return
    try {
      const lines = await this.deps.lines(turn.url)
      const mine = lines.find((l) => l.claim === turn.name && l.status !== 'done' && l.lane === 'work')
      if (mine) {
        turn.line = mine.id
      } else {
        const source = isHousekeeping(turn.title) ? turn.prompt : turn.title ?? turn.prompt
        const text = isHousekeeping(source) ? null : boardLine(source)
        if (!text || turn.ended) return
        const made = await this.deps.post(turn.url, { input: 'new', value: `${turn.name}: ${text}`, via: 'cookrew' })
        if (!made.ok || !made.line) return this.say(`could not add ${turn.name}'s line: ${made.msg}`)
        turn.line = made.line
        turn.own = true
      }
      if (turn.ended) return this.finish(turn)
      if (turn.waiting) await this.mark(turn, true)
    } catch (error) {
      this.say(`board unreachable for ${turn.name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private setWaiting(terminalId: string, waiting: boolean): void {
    const turn = this.turns.get(terminalId)
    if (!turn) return
    turn.waiting = waiting
    if (turn.line) void this.mark(turn, waiting)
  }

  private async mark(turn: Turn, waiting: boolean): Promise<void> {
    if (!turn.line) return
    if (!waiting && !turn.marked) return
    const done = await this.op(turn, waiting ? 'wait on the owner' : 'resume')
    if (done) turn.marked = waiting
  }

  private end(terminalId: string, reply: string | null): void {
    const turn = this.turns.get(terminalId)
    if (!turn) return
    this.turns.delete(terminalId)
    turn.ended = true
    turn.reply = reply
    if (turn.timer !== null) {
      this.deps.clearTimer(turn.timer)
      turn.timer = null
      return
    }
    void this.finish(turn)
  }

  /** Once per turn, when it has ended and its line is known. */
  private async finish(turn: Turn): Promise<void> {
    if (!turn.line || turn.finished) return
    turn.finished = true
    if (turn.own && (await this.stillOurs(turn))) {
      const result = boardLine(turn.reply, 100)
      await this.op(turn, result ? `done ${result}` : 'done')
    } else if (turn.marked) {
      await this.op(turn, 'resume')
    }
  }

  /** Whether the line is still Cookrew's: the agent may have taken it over with its own words. */
  private async stillOurs(turn: Turn): Promise<boolean> {
    try {
      const line = (await this.deps.lines(turn.url)).find((l) => l.id === turn.line)
      return line !== undefined && line.via === 'cookrew'
    } catch {
      return true
    }
  }

  private async op(turn: Turn, command: string): Promise<boolean> {
    if (!turn.line) return false
    try {
      const r = await this.deps.post(turn.url, { input: turn.line, value: `${turn.name}: ${command}`, via: 'cookrew' })
      if (!r.ok) this.say(`${turn.name} ${turn.line} ${command.split(' ')[0]}: ${r.msg}`)
      return r.ok
    } catch (error) {
      this.say(`board unreachable for ${turn.name}: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  private say(message: string): void {
    this.deps.log?.(`[cookrew] todo board: ${message}`)
  }
}
