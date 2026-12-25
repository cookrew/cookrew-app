// A herdr of a test's own for the status feed (src/main/herdr-agent-status.ts):
// its panes, the agents in them, and every question it was asked. It answers
// `agent list` and `pane list` in herdr 0.9.5's envelopes and counts a state's
// changes as herdr does. The feed's looks are run by hand (FeedRig.beat), so a
// test says when time passes.
import {
  HerdrStatusFeed,
  type HerdrStatus,
  type StatusAnswer,
  type StatusFeedOptions,
  type StatusObservation,
  type StatusRetraction
} from '../../src/main/herdr-agent-status'

type Said = HerdrStatus | 'unknown'

interface FakePane {
  label: string | null
  agent: { status: Said; seq: number } | null
}

export class FakeHerdr {
  /** Every question so far, as herdr's CLI spells it. */
  readonly asked: string[] = []
  private readonly panes = new Map<string, FakePane>()
  private away = false
  private cheap = true
  private counts = true
  private held: Promise<void> | null = null
  private readonly junk = new Map<string, string>()

  /** Make a pane, or name it again. No label: a pane that is not Cookrew's. */
  pane(paneId: string, label: string | null = null): this {
    this.panes.set(paneId, { label, agent: this.panes.get(paneId)?.agent ?? null })
    return this
  }

  /** The agent in this pane is in this state now. A change is counted, the same word again is not. */
  say(paneId: string, status: Said): this {
    const pane = this.panes.get(paneId) ?? { label: null, agent: null }
    const seq = pane.agent === null ? 1 : pane.agent.seq + (pane.agent.status === status ? 0 : 1)
    this.panes.set(paneId, { ...pane, agent: { status, seq } })
    return this
  }

  /** The agent is gone and the pane stays: `agent list` names it no more. */
  release(paneId: string): this {
    const pane = this.panes.get(paneId)
    if (pane) this.panes.set(paneId, { ...pane, agent: null })
    return this
  }

  close(paneId: string): this {
    this.panes.delete(paneId)
    return this
  }

  /** No answer to anything, until `back`. */
  gone(): this {
    this.away = true
    return this
  }

  back(): this {
    this.away = false
    return this
  }

  /** Answers come by a child process (the socket could not be asked), or over the socket again. */
  byChild(on = true): this {
    this.cheap = !on
    return this
  }

  /** A herdr that does not count state changes: no `state_change_seq` in its answers. */
  uncounted(): this {
    this.counts = false
    return this
  }

  /** What this question is answered with instead of a listing, until `text` is null. */
  garble(question: 'agent list' | 'pane list', text: string | null): this {
    if (text === null) this.junk.delete(question)
    else this.junk.set(question, text)
    return this
  }

  /** Answers are kept back from now on, each as it stood when it was asked for; the function lets them go. */
  hold(): () => void {
    let release: () => void = () => undefined
    this.held = new Promise<void>((free) => {
      release = free
    })
    return () => {
      this.held = null
      release()
    }
  }

  readonly ask = async (args: string[]): Promise<StatusAnswer> => {
    const question = args.join(' ')
    this.asked.push(question)
    const away = this.away
    const text = this.junk.get(question) ?? this.answer(question)
    const cheap = this.cheap
    if (this.held) await this.held
    if (away) throw new Error(`herdr ${question}: no server`)
    return { text, cheap }
  }

  /** How many times a question was asked. */
  times(question: 'agent list' | 'pane list'): number {
    return this.asked.filter((asked) => asked === question).length
  }

  private answer(question: string): string {
    if (question === 'pane list') {
      const panes = [...this.panes].map(([paneId, pane]) => ({
        pane_id: paneId,
        label: pane.label,
        agent_status: pane.agent?.status ?? 'unknown'
      }))
      return JSON.stringify({ id: 'cli:pane:list', result: { type: 'pane_list', panes } })
    }
    if (question === 'agent list') {
      const agents = [...this.panes].flatMap(([paneId, pane]) =>
        pane.agent === null
          ? []
          : [{ pane_id: paneId, agent: 'claude', agent_status: pane.agent.status, ...(this.counts ? { state_change_seq: pane.agent.seq } : {}) }]
      )
      return JSON.stringify({ id: 'cli:agent:list', result: { type: 'agent_list', agents } })
    }
    return JSON.stringify({ id: 'cli', error: { code: 'unknown_method', message: question } })
  }
}

export interface FeedRig {
  feed: HerdrStatusFeed
  herdr: FakeHerdr
  /** What the feed announced, in order: `name:state` for 'status', `name:-` for 'retracted'. */
  said: string[]
  /** How long the feed waits before its next look, ms; null when no look is scheduled. */
  nextIn: () => number | null
  /** Let that wait pass: the look is made, and its answer taken. */
  beat: () => Promise<void>
}

/** A started feed on this herdr, after its first look. */
export async function feedOn(herdr: FakeHerdr, options: Partial<StatusFeedOptions> = {}): Promise<FeedRig> {
  let next: { run: () => void; ms: number } | null = null
  const feed = new HerdrStatusFeed({
    ask: herdr.ask,
    schedule: (run, ms) => {
      const mine = { run, ms }
      next = mine
      return () => {
        if (next === mine) next = null
      }
    },
    ...options
  })
  const said: string[] = []
  feed.on('status', ({ sessionName, status }: StatusObservation) => said.push(`${sessionName}:${status}`))
  feed.on('retracted', ({ sessionName }: StatusRetraction) => said.push(`${sessionName}:-`))
  feed.start()
  await feed.whenLooked()
  return {
    feed,
    herdr,
    said,
    nextIn: () => next?.ms ?? null,
    beat: async () => {
      const due = next
      if (due === null) throw new Error('the feed has no look scheduled')
      next = null
      due.run()
      await feed.whenLooked()
    }
  }
}
