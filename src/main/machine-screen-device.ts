import { MOD_META } from '../shared/cast-input'
import type { CardControl, RemoteAnswer, RemotePlatform, ViewerWho } from '../shared/remote-access'
import type { UseTarget } from '../shared/use-url'
import { openCastLine, type CastFrame, type CastLine, type MachineCall } from './machine-cast-line'
import { STREAM_PACE, type PixelDevice, type PixelFrame, type RemoteGate } from './pixel-instance'
import { SESSION_FRESH_MS } from './remote-probe'
import type { Gesture, PointerCall, ScreenPoints } from './vphone-input'

/**
 * THE SCREEN OF ANOTHER MACHINE OF THE ACCOUNT, ON A CARD HERE (`screen://main?machine=<id>`).
 *
 * The owner asked an agent for the other computer's desktop, handed over to work in, with no second
 * sign-in inside a page (2026-12-25). The two machines already know each other: this one holds a key
 * there. So the card asks that machine for a card of its screen, as the console's picker does, reads
 * that card's live view (machine-cast-line.ts), and is a screen card here like any other: every
 * viewer of this machine sees it, and `cookrew browser handoff` hands it over.
 *
 * THAT MACHINE DECIDES. Its switch, its lock, its Stop and its grant (remote-desk.ts) hold as for any
 * device away from it: this one takes control there under its own name, and what it refuses is said on
 * the card in its words. Here, control belongs to the viewer that took it, as on this machine's own
 * screen; an agent needs that machine's switch, no more and no less than on its own.
 */

export interface MachineScreenDeps {
  readonly call: MachineCall
  /** What to call that machine. */
  name(): string
  /** Who may drive changed: the card's viewers hear it. */
  changed(): void
  readonly now?: () => number
  readonly wait?: (ms: number) => Promise<void>
  /** How long a first picture, or a grant, may take. */
  readonly answerMs?: number
  readonly offlineMs?: number
  readonly askMs?: number
}

const ANSWER_MS = 13_000
/** Offline as a view opens is that card's last word from before; it looks again for a new viewer, and this long is a real no. */
const OFFLINE_SETTLES_MS = 3_000
/** Past what that machine remembers of its display (remote-probe.ts · SESSION_FRESH_MS) and of its screens: before that it still says asleep. */
const WAKE_MS = SESSION_FRESH_MS + 500
/** One small question to that machine. Its list of windows may take it 12 s by itself. */
const ASK_MS = 30_000
const PASTE_MAX = 4096
const KEYS: Readonly<Record<string, string>> = {
  return: 'Enter', delete: 'Backspace', tab: 'Tab', escape: 'Escape', space: 'Space',
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight'
}

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value.slice(0, 400) : null)

/** What that machine last said of the card. */
interface Far {
  readonly state: string
  readonly message: string | null
  readonly input: boolean
  readonly switchOn: boolean
  readonly until: number | null
  readonly heldBy: string | null
  readonly machine: RemotePlatform
}

const UNHEARD: Far = { state: 'connecting', message: null, input: false, switchOn: false, until: null, heldBy: null, machine: 'linux' }

export function farOf(said: Record<string, unknown>): Far {
  const control = record(said.control)
  const machine = control.machine
  return {
    state: text(said.state) ?? 'connecting',
    message: text(said.message),
    input: said.input === true,
    switchOn: control.switchOn === true,
    until: typeof control.until === 'number' ? control.until : null,
    heldBy: text(control.heldBy),
    machine: machine === 'darwin' || machine === 'win32' ? machine : 'linux'
  }
}

/** The key message a viewer would send for a gesture's key. */
export function keyMessage(name: string, mods: unknown): Record<string, unknown> {
  if (mods === 'cmd' && /^[a-z0-9]$/i.test(name)) {
    const upper = name.toUpperCase()
    return { t: 'key', key: name, code: /\d/.test(name) ? `Digit${name}` : `Key${upper}`, mods: MOD_META }
  }
  const key = KEYS[name]
  if (key === undefined || mods !== undefined) throw new Error(`That screen does not take '${mods === undefined ? '' : `${String(mods)}+`}${name}' from here`)
  return { t: 'key', key }
}

export class MachineScreenDevice implements PixelDevice {
  readonly pace = STREAM_PACE
  readonly remote: RemoteGate
  private line: CastLine | null = null
  private card: string | null = null
  private latest: CastFrame | null = null
  /** The number a press names: the picture's, or a later `same`. */
  private aim: { readonly seq: number; readonly revision: number } | null = null
  private far: Far = UNHEARD
  private lost: string | null = null
  /** Since when that machine says its screen is offline. */
  private offlineAt: number | null = null
  /** Its display was woken for this card since it last rested. */
  private woke = false
  /** The attempt under way, and which stretch of use it belongs to: resting or closing starts another. */
  private opening: Promise<ScreenPoints> | null = null
  private visit = 0
  /** The viewer here that took control. */
  private holder: ViewerWho | null = null
  private readonly waiting = new Set<() => void>()
  private readonly now: () => number
  private readonly wait: (ms: number) => Promise<void>

  constructor(
    readonly target: UseTarget,
    private readonly deps: MachineScreenDeps
  ) {
    this.now = deps.now ?? Date.now
    this.wait = deps.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.remote = {
      // Said by capture, in that machine's words: the states here are this machine's.
      blocked: async () => null,
      inputRefusal: () => this.inputRefusal(),
      agentRefusal: () => null,
      mayDrive: (who) => this.held() && this.holder?.key === who.key,
      cardControl: (who) => this.control(who),
      admit: () => null,
      enter: () => () => undefined
    }
  }

  title = (): string => this.deps.name()

  private held(): boolean {
    // That machine's word, not this one's clock: it says so when the time is up.
    return this.far.until !== null
  }

  private control(who: ViewerWho): CardControl {
    const mine = this.held() && this.holder?.key === who.key
    // Taken by an agent here, nobody holds it: the person may take it at once.
    const other = this.held() && !mine ? (this.holder?.name ?? null) : this.far.heldBy
    return { switchOn: this.far.switchOn, until: mine ? this.far.until : null, heldBy: other, awake: false, machine: this.far.machine }
  }

  private say(why: string): Error {
    return new Error(`${this.deps.name()}: ${why}`)
  }

  private told(): void {
    for (const wake of [...this.waiting]) wake()
  }

  /** Waits for that machine to say something that settles it; null when it did not in time. */
  private until<T>(settled: () => T | null): Promise<T | null> {
    const at = settled()
    if (at !== null) return Promise.resolve(at)
    return new Promise((resolve) => {
      const done = (value: T | null): void => {
        clearTimeout(timer)
        this.waiting.delete(look)
        resolve(value)
      }
      const look = (): void => {
        const value = settled()
        if (value !== null) done(value)
      }
      const timer = setTimeout(() => done(null), this.deps.answerMs ?? ANSWER_MS)
      this.waiting.add(look)
    })
  }

  private async ask(route: string, body?: unknown): Promise<Record<string, unknown>> {
    const signal = AbortSignal.timeout(this.deps.askMs ?? ASK_MS)
    const init: RequestInit = body === undefined ? { signal } : { signal, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    const answer = await this.deps.call(route, init).catch(() => {
      throw this.say('it did not answer in time')
    })
    if (answer === null) throw this.say('it cannot be reached right now. Is Cookrew open there, on the same account?')
    const said = record(await answer.json().catch(() => null))
    if (!answer.ok) throw this.say(text(said.error) ?? `it answered ${answer.status}`)
    return said
  }

  /** The line goes; who holds control here outlives it, as the grant does there. */
  private drop(): void {
    this.line?.close()
    this.line = null
    this.latest = null
    this.aim = null
    this.lost = null
    this.offlineAt = null
    this.far = UNHEARD
  }

  /**
   * One attempt at a time. A card gives an open 15 s and asks again; on a slow line each ask used to
   * throw the last one away as it was about to answer, so the card never opened and the line that
   * carries everything else to that machine stayed full. The next ask joins the attempt under way.
   */
  open(): Promise<ScreenPoints> {
    if (this.opening !== null) return this.opening
    const opening = this.attempt().finally(() => {
      if (this.opening === opening) this.opening = null
    })
    this.opening = opening
    return opening
  }

  private async attempt(): Promise<ScreenPoints> {
    const visit = this.visit
    try {
      return await this.connect(visit)
    } catch (error) {
      if (visit !== this.visit || !(await this.wake())) throw error
      return this.connect(visit)
    }
  }

  /**
   * Its display is asleep and somebody opened this card to see it: woken, once until the card rests.
   * Not at every retry: a display woken again and again never reaches its lock.
   */
  private async wake(): Promise<boolean> {
    if (this.woke) return false
    try {
      const { state } = await this.ask('api/use/sources/access')
      if (record(state).id !== 'display-asleep') return false
      this.woke = true
      await this.ask('api/use/sources/wake', {})
      await this.wait(WAKE_MS)
      // Read afresh: a pick is answered from its last list for a while, and that one says asleep.
      await this.ask('api/use/sources')
      return true
    } catch {
      return false
    }
  }

  private async connect(visit: number): Promise<ScreenPoints> {
    this.drop()
    const source = this.target.kind === 'window' ? `window:${this.target.windowId}` : `screen:${this.target.name}`
    const card = record((await this.ask('api/use/sources/open', { source })).card)
    if (typeof card.id !== 'string') throw this.say('it did not make a card of its screen')
    // Let go of while it was asked: nothing may be left open there.
    if (visit !== this.visit) throw this.say('the card was closed')
    this.card = card.id
    const line = openCastLine(this.deps.call, card.id, {
      frame: (frame) => {
        if (this.line !== line) return
        this.latest = frame
        this.aim = { seq: frame.seq, revision: frame.revision }
        line.painted(frame.seq)
        this.told()
      },
      same: (seq, revision) => {
        if (this.line === line && this.aim) this.aim = { seq, revision: revision ?? this.aim.revision }
        line.painted(seq)
      },
      said: (said) => this.line === line && this.heard(said),
      closed: (why) => {
        if (this.line !== line) return
        this.lost = this.far.state === 'offline' ? (this.far.message ?? why) : why
        this.told()
        this.deps.changed()
      }
    })
    this.line = line
    const settles = this.deps.offlineMs ?? OFFLINE_SETTLES_MS
    const first = await this.until(() => this.latest ?? this.lost ?? (this.offlineAt !== null && this.now() - this.offlineAt >= settles ? this.refusal() : null))
    if (first === null) throw this.say('its screen sent no picture')
    if (typeof first === 'string') throw this.say(first)
    return { width: first.width, height: first.height }
  }

  private heard(said: Record<string, unknown>): void {
    if (said.t === 'status') {
      const before = this.far
      this.far = farOf(said)
      if (this.far.state !== 'offline') this.offlineAt = null
      else if (this.offlineAt === null) {
        this.offlineAt = this.now()
        setTimeout(() => this.told(), (this.deps.offlineMs ?? OFFLINE_SETTLES_MS) + 20)
      }
      if (this.far.until === null && before.until !== null) this.holder = null
      this.deps.changed()
    } else if (said.t === 'error') this.lost = text(said.msg) ?? 'it closed the view'
    this.told()
  }

  private refusal(): string | null {
    return this.lost ?? (this.far.state === 'offline' ? (this.far.message ?? 'its screen is offline') : null)
  }

  async capture(): Promise<PixelFrame> {
    const why = this.refusal()
    if (why !== null) throw this.say(why)
    const frame = this.latest
    if (frame === null) throw this.say('its screen sent no picture')
    return { jpeg: frame.jpeg, points: { width: frame.width, height: frame.height } }
  }

  inputRefusal(): string | null {
    if (this.far.state !== 'live' || this.far.switchOn) return null
    return `Remote control is off on ${this.deps.name()}: turn it on there, in Cookrew's ⋯ menu or with \`cookrew remote on\` in a terminal of its own`
  }

  /** Control of the card there, under this machine's name; the reason in words when it is refused. */
  private async take(): Promise<void> {
    if (this.held() && this.far.input) return
    if (this.card === null) throw this.say('take a screenshot first')
    await this.ask('api/use/sources/control', { card: this.card, on: true })
    const granted = await this.until(() => (this.held() && this.far.input ? true : this.lost !== null ? false : null))
    if (granted !== true) throw this.say('control was not given')
  }

  /** The card's Take control and Give back, for a viewer here (use-source-service.ts · control). */
  async setControl(who: ViewerWho, on: boolean): Promise<RemoteAnswer> {
    if (!on) {
      if (this.holder !== null && this.holder.key !== who.key && !who.here) return { ok: true }
      this.holder = null
      if (this.card !== null) await this.ask('api/use/sources/control', { card: this.card, on: false }).catch(() => undefined)
      this.deps.changed()
      return { ok: true }
    }
    if (this.held() && this.holder !== null && this.holder.key !== who.key && !who.here) return { ok: false, error: `${this.holder.name} has control` }
    try {
      await this.take()
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    this.holder = who
    this.deps.changed()
    return { ok: true }
  }

  private send(message: Record<string, unknown>, at?: { x: number; y: number }): void {
    const { line, aim, latest } = this
    if (line === null || aim === null || latest === null || this.lost !== null) throw this.say(this.lost ?? 'it is not connected')
    line.send({ ...message, revision: aim.revision, frameSeq: aim.seq, ...(at ? { x: at.x * latest.scale, y: at.y * latest.scale } : {}) })
  }

  async perform(gesture: Gesture): Promise<void> {
    await this.take()
    const p = gesture.params
    const point = (x: number | string, y: number | string) => ({ x: Number(x), y: Number(y) })
    switch (gesture.method) {
      case 'input.tap':
        return this.send({ t: 'tap' }, point(p.x, p.y))
      case 'input.swipe':
        this.send({ t: 'down' }, point(p.x1, p.y1))
        await this.wait(Math.min(5, Math.max(0, Number(p.seconds) || 0)) * 1000)
        this.send({ t: 'move', buttons: 1 }, point(p.x2, p.y2))
        return this.send({ t: 'up' }, point(p.x2, p.y2))
      case 'input.scroll':
        return this.send({ t: 'wheel', dx: Number(p.dx) || 0, dy: Number(p.dy) || 0 }, point(p.x, p.y))
      case 'input.key':
        return this.send(keyMessage(String(p.name), p.mods))
      case 'input.type':
      case 'input.paste': {
        const all = Array.from(String(p.text ?? ''))
        for (let i = 0; i < all.length; i += PASTE_MAX / 2) this.send({ t: 'paste', text: all.slice(i, i + PASTE_MAX / 2).join('') })
      }
    }
  }

  async pointer(call: PointerCall): Promise<void> {
    if (!this.held()) return
    const t = call.method === 'input.down' ? { t: 'down' } : call.method === 'input.up' ? { t: 'up' } : { t: 'move', buttons: 1 }
    this.send(t, call.params)
  }

  /** Nobody is looking: that machine stops being watched, and its control goes back. */
  rest(): void {
    const { card } = this
    this.holder = null
    this.woke = false
    this.visit += 1
    this.opening = null
    if (card !== null && this.held()) void this.ask('api/use/sources/control', { card, on: false }).catch(() => undefined)
    this.drop()
  }

  async close(): Promise<void> {
    this.rest()
  }
}
