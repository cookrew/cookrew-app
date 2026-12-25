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
// - the turn ends: every line the agent still holds goes FOR REVIEW, with the
//   reply's first line as its result and the cards it made in the turn (owner
//   12-08: 「agent做完并没有让他闭环，或者交给人/agent去处理」: a line the agent added
//   used to be left to it, and stayed in progress for days). The person or a
//   coordinator accepts it or reopens it; the agent's next turn takes it back.
//
// A turn that ended while the app was down is closed at the next start: the
// turns in flight are written down (board-carry.ts), and one that did not go on
// is looked at until its end is certain (recover).
//
// A turn shorter than CLAIM_DELAY_MS leaves nothing. A card known only by
// detection (no terminal attached) counts too, its ends and waits once they
// hold SETTLE_MS. Every board call is best effort: a board that is down costs
// the board its line, never the turn.

import type { TerminalActivity, TurnPhase } from '../shared/turn'
import type { CarriedTurn, TurnCarry } from './board-carry'
import { boardName } from './todo-board'

export const CLAIM_DELAY_MS = 20_000
/**
 * How long a DETECTED end or wait (a card no terminal of Cookrew's is attached
 * to: herdr's or the pane's guess, `mirrorless`) must hold before it counts. A
 * detector that flaps thinking -> idle -> thinking is one turn, not two.
 */
export const SETTLE_MS = 8_000
const MAX_LINE = 120
/** How often, and how many times, a start looks for the end of a turn the last run left open, and a review the board did not take is said again. */
export const RECOVER_MS = 30_000
export const RECOVER_LOOKS = 40
/** The result of a line whose turn ended with nobody to hear its reply. */
export const ENDED_AWAY = 'its turn ended while Cookrew was away'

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
  /** The holder's card id, on lines held since the sheet keeps it. */
  readonly claimId?: string | null
  readonly status: string
  readonly lane: string
  /** 'cookrew' while the line is still the one Cookrew added; null once the agent took it over. */
  readonly via?: string | null
}

/** A card the agent made in its turn, as the line's result shows it (note-site/board.mjs · artifactsOf). */
export interface BoardArtifact {
  readonly id: string
  readonly kind: 'browser' | 'note'
  readonly name: string
  readonly url: string | null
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
  post(url: string, op: { input: string; value: string; via: 'cookrew'; artifacts?: readonly BoardArtifact[] }): Promise<BoardOpResult>
  /** The browser and note cards wired to the agent now. */
  artifactsOf?(terminalId: string): readonly BoardArtifact[]
  lines(url: string): Promise<readonly BoardLineView[]>
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  log?(message: string): void
  /** The turns in flight, kept across a restart; absent, none is. */
  carry?: TurnCarry
  /** A turn begun at `since` and never seen to end: its reply once its end is certain, null while it is not. */
  ended?(terminalId: string, since: number): { readonly reply: string | null } | null
  now?(): number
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
  terminalId: string
  /** Its line is being looked up or added: the end waits for that, then finishes. */
  claiming: boolean
  /** The cards wired to the agent when the turn began: the others are what it made. */
  hadCards: ReadonlySet<string>
  /** As it is written down (board-carry.ts). */
  carried: CarriedTurn
  /** How often its review was tried and not taken. */
  tries: number
}

/** Not a line of an earlier agent that wore the same name ("Agent (5)"). */
const isHeldBy = (line: BoardLineView, turn: Turn): boolean => line.claim === turn.name && (!line.claimId || line.claimId === turn.terminalId)

/** One line per turn, per card, on the workspace's board. */
export class BoardTurns {
  private readonly phases = new Map<string, TurnPhase>()
  private readonly turns = new Map<string, Turn>()
  /** A detected end or wait not yet settled, per card. */
  private readonly unsettled = new Map<string, { step: 'end' | 'wait'; timer: unknown }>()
  /** Every turn whose lines are not closed yet, as written down, per card. */
  private readonly open = new Map<string, CarriedTurn>()
  /** Those the last run left, not heard of in this one. */
  private readonly left = new Set<string>()
  private stopped = false

  constructor(private readonly deps: BoardTurnsDeps) {
    for (const turn of deps.carry?.load() ?? []) {
      this.open.set(turn.id, turn)
      this.left.add(turn.id)
    }
    if (this.left.size > 0) this.recoverIn(RECOVER_LOOKS)
  }

  /** The app is going down: what its teardown says of an agent is no end of a turn. */
  stop(): void {
    this.stopped = true
  }

  private recoverIn(looks: number): void {
    this.deps.setTimer(() => void this.recover(looks), RECOVER_MS)
  }

  /** Close the lines of the turns the last run left open and that ended while nobody watched. */
  private async recover(looks: number): Promise<void> {
    if (this.stopped) return
    for (const id of [...this.left]) {
      const carried = this.open.get(id)
      const card = this.deps.cardOf(id)
      const end = card && carried ? this.deps.ended?.(id, carried.since) : null
      if (!card || !carried) {
        this.left.delete(id)
        this.close(id, carried)
      } else if (end) {
        this.left.delete(id)
        await this.finish({ ...this.turnOf(id, card, carried), ended: true, reply: end.reply ?? ENDED_AWAY })
      }
    }
    if (this.left.size > 0 && looks > 1) this.recoverIn(looks - 1)
  }

  private keep(turn: CarriedTurn): void {
    this.open.set(turn.id, turn)
    this.deps.carry?.save([...this.open.values()])
  }

  /** Its lines are closed; a turn begun since keeps its own entry. */
  private close(id: string, turn: CarriedTurn | undefined): void {
    if (this.open.get(id) !== turn) return
    if (this.open.delete(id)) this.deps.carry?.save([...this.open.values()])
  }

  onActivity(a: TerminalActivity): void {
    if (this.stopped) return
    // Every agent, attached or not: a card nobody opened since launch is known
    // only by what is detected of it (mirrorless), and it is most of a fleet.
    // Its ends and waits settle first (SETTLE_MS); its starts wait CLAIM_DELAY_MS anyway.
    if (!a.agent) return
    const prev = this.phases.get(a.terminalId) ?? null
    this.phases.set(a.terminalId, a.phase)
    const turn = this.turns.get(a.terminalId)
    if (turn) {
      // Sous's title lands after the turn starts; the prompt echo can too.
      turn.title = a.title ?? turn.title
      turn.prompt = turn.prompt ?? a.prompt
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

  /** The card has a new name, and the board already moved its lines to it: the turn in flight goes on under it. */
  renamed(terminalId: string, name: string): void {
    const turn = this.turns.get(terminalId)
    if (turn) turn.name = boardName(name)
  }

  /** A card that went away: its turn ends with nothing more said. */
  forget(terminalId: string): void {
    this.phases.delete(terminalId)
    const held = this.unsettled.get(terminalId)
    if (held) this.deps.clearTimer(held.timer)
    this.unsettled.delete(terminalId)
    this.left.delete(terminalId)
    if (this.turns.has(terminalId)) return this.end(terminalId, null)
    // In no turn, and what it holds (given to it and never begun) is nobody's any more.
    const card = this.deps.cardOf(terminalId)
    const carried = this.open.get(terminalId) ?? { id: terminalId, since: 0, had: [] }
    if (card) void this.finish({ ...this.turnOf(terminalId, card, carried), ended: true })
  }

  private start(a: TerminalActivity): void {
    this.end(a.terminalId, null)
    const card = this.deps.cardOf(a.terminalId)
    if (!card) return
    // Going on across a restart: what it made before it still counts as made in the turn.
    const had = this.left.delete(a.terminalId) ? this.open.get(a.terminalId)?.had : undefined
    const carried: CarriedTurn = {
      id: a.terminalId,
      since: this.deps.now?.() ?? Date.now(),
      had: had ?? (this.deps.artifactsOf?.(a.terminalId) ?? []).map((c) => c.id)
    }
    this.keep(carried)
    const turn: Turn = { ...this.turnOf(a.terminalId, card, carried), prompt: a.prompt, title: a.title, waiting: a.phase === 'waiting' }
    turn.timer = this.deps.setTimer(() => void this.claim(turn), CLAIM_DELAY_MS)
    this.turns.set(a.terminalId, turn)
    // Working again with nothing in progress: its newest line up for review comes back to it.
    void this.takeBack(turn)
  }

  private turnOf(terminalId: string, card: { readonly url: string; readonly name: string }, carried: CarriedTurn): Turn {
    return {
      url: card.url,
      name: boardName(card.name),
      prompt: null,
      title: null,
      waiting: false,
      line: null,
      own: false,
      marked: false,
      timer: null,
      ended: false,
      reply: null,
      finished: false,
      terminalId,
      claiming: false,
      hadCards: new Set(carried.had),
      carried,
      tries: 0
    }
  }

  /** Its newest line for review back in progress, unless it already works on one (older ones wait for the person). */
  private async takeBack(turn: Turn): Promise<void> {
    try {
      const mine = (await this.deps.lines(turn.url)).filter((l) => isHeldBy(l, turn))
      if (mine.some((l) => l.status === 'doing' || l.status === 'waiting')) return
      const newest = mine.filter((l) => l.status === 'review').sort((a, b) => Number(b.id.slice(1)) - Number(a.id.slice(1)))[0]
      if (newest) await this.opOn(turn, newest.id, 'resume')
    } catch (error) {
      this.say(`board unreachable for ${turn.name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private async claim(turn: Turn): Promise<void> {
    turn.timer = null
    if (turn.ended) return
    turn.claiming = true
    try {
      const lines = await this.deps.lines(turn.url)
      const mine = lines.find((l) => isHeldBy(l, turn) && l.status !== 'done' && l.lane === 'work')
      if (mine) {
        turn.line = mine.id
      } else {
        const text = boardLine(turn.title) ?? boardLine(turn.prompt)
        if (!text || turn.ended) return
        const made = await this.deps.post(turn.url, { input: 'new', value: `${turn.name}: ${text}`, via: 'cookrew' })
        if (!made.ok || !made.line) return this.say(`could not add ${turn.name}'s line: ${made.msg}`)
        turn.line = made.line
        turn.own = true
      }
      if (!turn.ended && turn.waiting) await this.mark(turn, true)
    } catch (error) {
      this.say(`board unreachable for ${turn.name}: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      turn.claiming = false
      if (turn.ended) await this.finish(turn)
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
      // Ended before its line was claimed: nothing is added, but what it holds still goes for review.
      this.deps.clearTimer(turn.timer)
      turn.timer = null
    }
    if (!turn.claiming) void this.finish(turn)
  }

  /**
   * Once per turn, when it has ended: every line the agent still holds goes for
   * review, with the reply and the cards it made. A line it finished is left done.
   */
  private async finish(turn: Turn): Promise<void> {
    if (turn.finished) return
    turn.finished = true
    const result = boardLine(turn.reply, 100)
    const made = (this.deps.artifactsOf?.(turn.terminalId) ?? []).filter((c) => !turn.hadCards.has(c.id))
    let taken = true
    try {
      const held = (await this.deps.lines(turn.url)).filter((l) => isHeldBy(l, turn) && (l.status === 'doing' || l.status === 'waiting'))
      for (const line of held) taken = (await this.opOn(turn, line.id, result ? `review ${result}` : 'review', made)) && taken
    } catch (error) {
      taken = false
      this.say(`board unreachable for ${turn.name}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (taken) return this.close(turn.terminalId, turn.carried)
    // Said again in a while, and still written down for the next start; a turn begun since closes its lines itself.
    if (turn.tries < RECOVER_LOOKS) this.deps.setTimer(() => void this.again(turn), RECOVER_MS)
  }

  private async again(turn: Turn): Promise<void> {
    if (this.stopped || this.turns.has(turn.terminalId)) return
    await this.finish({ ...turn, finished: false, tries: turn.tries + 1 })
  }

  private async op(turn: Turn, command: string): Promise<boolean> {
    return turn.line ? this.opOn(turn, turn.line, command) : false
  }

  private async opOn(turn: Turn, line: string, command: string, artifacts: readonly BoardArtifact[] = []): Promise<boolean> {
    try {
      const r = await this.deps.post(turn.url, { input: line, value: `${turn.name}: ${command}`, via: 'cookrew', ...(artifacts.length ? { artifacts } : {}) })
      if (!r.ok) this.say(`${turn.name} ${line} ${command.split(' ')[0]}: ${r.msg}`)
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
