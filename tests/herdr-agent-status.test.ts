import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentStatus,
  agentsFrom,
  BEAT_MS,
  CHILD_BEAT_MS,
  HerdrStatusFeed,
  labelsFrom,
  REST_MS,
  RETRY_MS,
  setStatusFeed,
  statusFeed
} from '../src/main/herdr-agent-status'
import { FakeHerdr, feedOn } from './support/fake-herdr'

/**
 * This feed replaces a scraped signal with herdr's own word, so the tests that
 * matter most are about what it says when it does NOT know. A wrong "idle"
 * ends a turn early and mints a checkpoint from a half-finished reply.
 *
 * It asks herdr on a beat and no longer subscribes (see the file's header for
 * what the subscription cost herdr). The looks are run by hand here.
 */

const AGENTS = (agents: unknown): string => JSON.stringify({ id: 'x', result: { type: 'agent_list', agents } })
const PANES = (panes: unknown): string => JSON.stringify({ id: 'x', result: { type: 'pane_list', panes } })
const REFUSAL = '{"id":"x","error":{"code":"server_not_running","message":"no server"}}'

describe('agentsFrom — and what counts as no answer', () => {
  it('reads each agent: its pane, its state, herdr\'s count of the changes', () => {
    expect(
      agentsFrom(
        AGENTS([
          { pane_id: 'w1:p1', agent: 'claude', agent_status: 'working', state_change_seq: 41 },
          { pane_id: 'w2:p3', agent: 'codex', agent_status: 'done', state_change_seq: 7 }
        ])
      )
    ).toEqual([
      { paneId: 'w1:p1', status: 'working', seq: 41 },
      { paneId: 'w2:p3', status: 'done', seq: 7 }
    ])
  })

  it('reads `unknown` as itself — a RETRACTION, never mapped to a state', () => {
    // Two wrong readings of `unknown`, each caught live. Mapping it to idle
    // would end turns on herdr's uncertainty. But DISCARDING it (the first
    // design) left the previous status in the cache — a stale `working` that
    // held every turn open for five hours (the frozen checkpoint rail).
    expect(agentsFrom(AGENTS([{ pane_id: 'w1:p1', agent_status: 'unknown', state_change_seq: 2 }]))).toEqual([
      { paneId: 'w1:p1', status: 'unknown', seq: 2 }
    ])
  })

  it('reads a state word it does not know as unknown, and a herdr that does not count as no count', () => {
    expect(agentsFrom(AGENTS([{ pane_id: 'w1:p1', agent_status: 'compacting' }, { pane_id: 'w1:p2' }]))).toEqual([
      { paneId: 'w1:p1', status: 'unknown', seq: null },
      { paneId: 'w1:p2', status: 'unknown', seq: null }
    ])
  })

  it('drops an entry with no pane, and keeps the rest', () => {
    expect(agentsFrom(AGENTS([null, 'words', { agent_status: 'idle' }, { pane_id: 'w1:p1', agent_status: 'idle' }]))).toEqual([
      { paneId: 'w1:p1', status: 'idle', seq: null }
    ])
  })

  it('is null for what is not a listing, and [] for a listing of nobody', () => {
    expect(agentsFrom(REFUSAL)).toBeNull()
    expect(agentsFrom('not json')).toBeNull()
    expect(agentsFrom('')).toBeNull()
    expect(agentsFrom('null')).toBeNull()
    expect(agentsFrom(JSON.stringify({ result: { type: 'pane_list', panes: [] } }))).toBeNull()
    expect(agentsFrom(AGENTS([]))).toEqual([])
  })
})

describe('labelsFrom', () => {
  it('keeps only LABELLED panes — unlabelled ones are not Cookrew terminals', () => {
    const labels = labelsFrom(
      PANES([{ pane_id: 'w1:p1', label: 'cookrew_abc' }, { pane_id: 'w1:p2', label: null }, { pane_id: 'w1:p3' }, { pane_id: 'w1:p4', label: '' }, null])
    )
    expect(labels && [...labels]).toEqual([['w1:p1', 'cookrew_abc']])
  })

  it('is null when herdr is not running, and empty for a server with no panes', () => {
    expect(labelsFrom(REFUSAL)).toBeNull()
    expect(labelsFrom('garbage')).toBeNull()
    expect(labelsFrom(PANES([]))?.size).toBe(0)
  })
})

describe('the feed reports by COOKREW session name, not pane id', () => {
  it('knows every state at its first look, before anything changes', async () => {
    // Found live: a freshly started Cookrew held no status for any of 17 panes
    // that were all sitting at idle, since nothing had changed yet. Every one
    // of them would have fallen back to scraping for the whole run.
    const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'idle').pane('w1:p2', 'cookrew_def').say('w1:p2', 'working')
    const { feed } = await feedOn(herdr)
    expect(feed.statusFor('cookrew_abc')).toBe('idle')
    expect(feed.statusFor('cookrew_def')).toBe('working')
    expect(feed.connected).toBe(true)
    feed.stop()
  })

  it('is null for a session herdr has never reported on', async () => {
    const { feed } = await feedOn(new FakeHerdr().pane('w1:p1', 'cookrew_abc'))
    expect(feed.statusFor('cookrew_abc')).toBeNull()
    expect(feed.statusFor('cookrew_never')).toBeNull()
    feed.stop()
  })

  it('keeps the LATEST state across changes', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'idle')
    const { feed, beat } = await feedOn(herdr)
    for (const status of ['working', 'blocked', 'working', 'done'] as const) {
      herdr.say('w1:p1', status)
      await beat()
      expect(feed.statusFor('cookrew_abc')).toBe(status)
    }
    feed.stop()
  })

  it('ignores an agent in a pane Cookrew does not own, and does not ask about it again', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'idle').pane('w9:p9').say('w9:p9', 'working')
    const { feed, said, beat } = await feedOn(herdr)
    await beat()
    await beat()
    expect(said).toEqual(['cookrew_abc:idle'])
    // The panes' names were read once, for the first answer.
    expect(herdr.times('pane list')).toBe(1)
    expect(herdr.times('agent list')).toBe(3)
    feed.stop()
  })
})

describe('what the feed announces', () => {
  it('says a state when it first sees it and when it changes, and not again while it stands', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'idle')
    const { feed, said, beat } = await feedOn(herdr)
    await beat()
    herdr.say('w1:p1', 'working')
    await beat()
    await beat()
    expect(said).toEqual(['cookrew_abc:idle', 'cookrew_abc:working'])
    feed.stop()
  })

  it('any of herdr\'s four known states is said', async () => {
    // idle, working, blocked and done all mean the same thing to a boot timer:
    // herdr's detector found an agent, which it cannot do before one is
    // running. Narrowing to `idle` would miss every agent that boots straight
    // into work (a --resume that replays a turn).
    for (const status of ['idle', 'working', 'blocked', 'done'] as const) {
      const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc')
      const { feed, said, beat } = await feedOn(herdr)
      herdr.say('w1:p1', status)
      await beat()
      expect(said).toEqual([`cookrew_abc:${status}`])
      feed.stop()
    }
  })

  it('a refresh says every state once more, changed or not', async () => {
    // The boot timer takes a state said of a pane that was there before a
    // spawn as the sign of a reattach: it has to hear it at the spawn.
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle').pane('w1:p2', 'b').say('w1:p2', 'working')
    const { feed, said, beat } = await feedOn(herdr)
    said.length = 0
    feed.refresh()
    await feed.whenLooked()
    expect(said).toEqual(['a:idle', 'b:working'])
    await beat()
    expect(said).toEqual(['a:idle', 'b:working'])
    feed.stop()
  })

  it('a burst of refreshSoon is one look', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle')
    const { feed, said } = await feedOn(herdr)
    const before = herdr.times('agent list')
    said.length = 0
    for (let i = 0; i < 20; i++) feed.refreshSoon()
    await Promise.resolve()
    await feed.whenLooked()
    expect(herdr.times('agent list')).toBe(before + 1)
    expect(said).toEqual(['a:idle'])
    feed.stop()
  })

  it('herdr\'s unknown ERASES the state and is announced as a retraction, not as a state', async () => {
    // herdr reports `unknown` for a pane it cannot read: a shell, or an agent
    // that has not painted yet. Treating it as ready would time the pane's
    // creation rather than the agent's arrival; skipping it would leave the
    // old state standing.
    const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'working')
    const { feed, said, beat } = await feedOn(herdr)
    herdr.say('w1:p1', 'unknown')
    await beat()
    expect(feed.statusFor('cookrew_abc')).toBeNull()
    expect(said).toEqual(['cookrew_abc:working', 'cookrew_abc:-'])
    feed.stop()
  })

  it('withdraws nothing for a pane it held no state of', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'unknown')
    const { feed, said, beat } = await feedOn(herdr)
    await beat()
    expect(said).toEqual([])
    herdr.say('w1:p1', 'idle')
    await beat()
    expect(said).toEqual(['cookrew_abc:idle'])
    feed.stop()
  })

  it('withdraws the state of an agent that left its pane, and of a pane that closed', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'working').pane('w1:p2', 'b').say('w1:p2', 'idle')
    const { feed, said, beat } = await feedOn(herdr)
    said.length = 0
    herdr.release('w1:p1')
    await beat()
    expect(said).toEqual(['a:-'])
    expect(feed.statusFor('a')).toBeNull()
    herdr.close('w1:p2')
    await beat()
    expect(said).toEqual(['a:-', 'b:-'])
    expect(feed.statusFor('b')).toBeNull()
    feed.stop()
  })

  it('says that a state moved between two looks even when the same word stands at both', async () => {
    // working, done, working again inside one beat: a turn ended and the next
    // began. herdr counts the changes, so the look that finds `working` again
    // knows it is not the same `working`.
    const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'working')
    const { feed, said, beat } = await feedOn(herdr)
    herdr.say('w1:p1', 'done').say('w1:p1', 'working')
    await beat()
    expect(said).toEqual(['cookrew_abc:working', 'cookrew_abc:working'])
    await beat()
    expect(said).toHaveLength(2)
    feed.stop()
  })

  it('from a herdr that does not count: says a change by its word, and nothing for the same word', async () => {
    const herdr = new FakeHerdr().uncounted().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'working')
    const { feed, said, beat } = await feedOn(herdr)
    herdr.say('w1:p1', 'done').say('w1:p1', 'working')
    await beat()
    expect(said).toEqual(['cookrew_abc:working'])
    herdr.say('w1:p1', 'done')
    await beat()
    expect(said).toEqual(['cookrew_abc:working', 'cookrew_abc:done'])
    expect(feed.statusFor('cookrew_abc')).toBe('done')
    feed.stop()
  })

  it('a listener that throws does not stop the feed', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'working').pane('w1:p2', 'b').say('w1:p2', 'idle')
      const feed = new HerdrStatusFeed({ ask: herdr.ask, schedule: () => () => undefined })
      feed.on('status', () => {
        throw new Error('a window torn down at quit')
      })
      feed.on('retracted', () => {
        throw new Error('a window torn down at quit')
      })
      feed.start()
      await feed.whenLooked()
      expect(feed.statusFor('a')).toBe('working')
      expect(feed.statusFor('b')).toBe('idle')
      herdr.say('w1:p1', 'unknown')
      feed.refresh()
      await feed.whenLooked()
      expect(feed.statusFor('a')).toBeNull()
      expect(feed.connected).toBe(true)
      expect(errors).toHaveBeenCalled()
      feed.stop()
    } finally {
      errors.mockRestore()
    }
  })
})

describe('a pane made after the feed started', () => {
  it('reads the panes\' names again when an agent shows up in a pane it has no agent for', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle')
    const { feed, said, beat } = await feedOn(herdr)
    herdr.pane('w2:p1', 'b')
    await beat()
    // A pane with no agent in it yet is nothing to ask about.
    expect(herdr.times('pane list')).toBe(1)
    herdr.say('w2:p1', 'idle')
    await beat()
    expect(herdr.times('pane list')).toBe(2)
    expect(said).toEqual(['a:idle', 'b:idle'])
    await beat()
    expect(herdr.times('pane list')).toBe(2)
    feed.stop()
  })

  it('reads the name after the answer that named the pane, never before', async () => {
    // A name read first could be the name of the pane that had this id before.
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle')
    const { feed } = await feedOn(herdr)
    expect(herdr.asked).toEqual(['agent list', 'pane list'])
    feed.stop()
  })

  it('asks for no names while herdr has no agent to name', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a')
    const { feed, beat } = await feedOn(herdr)
    await beat()
    expect(herdr.asked).toEqual(['agent list', 'agent list'])
    expect(feed.connected).toBe(true)
    feed.stop()
  })

  it('gives a pane id herdr used again to the pane that has it now', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'old').say('w1:p1', 'working')
    const { feed, said, beat } = await feedOn(herdr)
    herdr.close('w1:p1')
    await beat()
    herdr.pane('w1:p1', 'new').say('w1:p1', 'idle')
    await beat()
    expect(said).toEqual(['old:working', 'old:-', 'new:idle'])
    expect(feed.statusFor('old')).toBeNull()
    expect(feed.statusFor('new')).toBe('idle')
    feed.stop()
  })

  it('follows a session whose agent is in another pane now', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'working')
    const { feed, said, beat } = await feedOn(herdr)
    herdr.close('w1:p1').pane('w2:p5', 'a').say('w2:p5', 'working')
    await beat()
    expect(feed.statusFor('a')).toBe('working')
    expect(said.filter((word) => word === 'a:-')).toEqual([])
    feed.stop()
  })

  it('does not announce two panes under one name against each other at every look', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'twin').say('w1:p1', 'idle').pane('w1:p2', 'twin').say('w1:p2', 'working')
    const { feed, said, beat } = await feedOn(herdr)
    await beat()
    await beat()
    expect(said).toEqual(['twin:working'])
    feed.stop()
  })
})

describe('how often it looks', () => {
  it('on the short beat while an agent works or asks, on the long one while every agent rests', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle').pane('w1:p2', 'b').say('w1:p2', 'done')
    const { feed, nextIn, beat } = await feedOn(herdr)
    expect(nextIn()).toBe(REST_MS)
    herdr.say('w1:p1', 'working')
    await beat()
    expect(nextIn()).toBe(BEAT_MS)
    herdr.say('w1:p1', 'blocked')
    await beat()
    expect(nextIn()).toBe(BEAT_MS)
    herdr.say('w1:p1', 'done')
    await beat()
    expect(nextIn()).toBe(REST_MS)
    feed.stop()
  })

  it('on the short beat for a while after a refresh: an agent is starting in the terminal just made', async () => {
    let now = 1_000
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle')
    const { feed, nextIn, beat } = await feedOn(herdr, { now: () => now, watchMs: 30_000 })
    expect(nextIn()).toBe(REST_MS)
    feed.refresh()
    await feed.whenLooked()
    expect(nextIn()).toBe(BEAT_MS)
    now += 29_999
    await beat()
    expect(nextIn()).toBe(BEAT_MS)
    now += 1
    await beat()
    expect(nextIn()).toBe(REST_MS)
    feed.stop()
  })

  it('told to watch: looks at once and keeps the short beat, and announces nothing that did not change', async () => {
    // A prompt on its way to a resting agent: its `working` is said within a
    // beat, not within the pace of a server where nothing happens.
    let now = 1_000
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle')
    const { feed, said, nextIn, beat } = await feedOn(herdr, { now: () => now, watchMs: 30_000 })
    const before = herdr.times('agent list')
    feed.watch()
    await feed.whenLooked()
    expect(herdr.times('agent list')).toBe(before + 1)
    expect(nextIn()).toBe(BEAT_MS)
    expect(said).toEqual(['a:idle'])
    herdr.say('w1:p1', 'working')
    await beat()
    expect(said).toEqual(['a:idle', 'a:working'])
    now += 30_000
    herdr.say('w1:p1', 'done')
    await beat()
    expect(nextIn()).toBe(REST_MS)
    feed.stop()
  })

  it('is told to watch as a prompt is sent to an agent', () => {
    const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
    const stamp = main.slice(main.indexOf('  noteDispatch: ('), main.indexOf('  takesUpOpenRows: true'))
    expect(stamp.indexOf('statusFeed()?.watch()')).toBeGreaterThan(0)
    expect(stamp.indexOf('statusFeed()?.watch()')).toBeLessThan(stamp.indexOf('turns.noteDispatch('))
  })

  it('never on the short beat while each answer costs a child process', async () => {
    const herdr = new FakeHerdr().byChild().pane('w1:p1', 'a').say('w1:p1', 'working')
    const { feed, nextIn, beat } = await feedOn(herdr)
    expect(nextIn()).toBe(CHILD_BEAT_MS)
    herdr.byChild(false)
    await beat()
    expect(nextIn()).toBe(BEAT_MS)
    feed.stop()
  })

  it('makes one look at a time, and one more for a refresh that came while a look was out', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle')
    const { feed, said } = await feedOn(herdr)
    said.length = 0
    const before = herdr.times('agent list')
    const free = herdr.hold()
    feed.refresh()
    // The answer on its way says idle; the state changes behind it.
    herdr.say('w1:p1', 'working')
    feed.refresh()
    feed.refresh()
    expect(herdr.times('agent list')).toBe(before + 1)
    free()
    await feed.whenLooked()
    expect(herdr.times('agent list')).toBe(before + 2)
    expect(feed.statusFor('a')).toBe('working')
    expect(said).toEqual(['a:idle', 'a:working'])
    feed.stop()
  })
})

describe('staleness — the frozen checkpoint rail (2026-08-09)', () => {
  // The conductor's turn store stopped at the SECOND the herdr server died
  // and stayed frozen for five hours: the feed cached `working`, the server
  // was gone, and nothing ever retracted it — so turn-tracker's poll returned
  // early on every tick and no turn could finalize.

  it('one unanswered look keeps what it holds and asks again a beat later', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'idle')
    const { feed, said, nextIn, beat } = await feedOn(herdr)
    herdr.gone()
    await beat()
    expect(feed.statusFor('cookrew_abc')).toBe('idle')
    expect(feed.connected).toBe(true)
    expect(nextIn()).toBe(BEAT_MS)
    herdr.back()
    const names = herdr.times('pane list')
    await beat()
    expect(feed.statusFor('cookrew_abc')).toBe('idle')
    expect(said).toEqual(['cookrew_abc:idle'])
    expect(nextIn()).toBe(REST_MS)
    // What answers after a silence may be another server: the panes' names are read again.
    expect(herdr.times('pane list')).toBe(names + 1)
    feed.stop()
  })

  it('a second unanswered look ERASES every cached status, and says nothing', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'working')
    const { feed, said, nextIn, beat } = await feedOn(herdr)
    herdr.gone()
    await beat()
    await beat()
    // Null means "no signal": callers fall back to inference, which is
    // strictly better than a fact about a world that has moved on.
    expect(feed.statusFor('cookrew_abc')).toBeNull()
    expect(feed.connected).toBe(false)
    expect(said).toEqual(['cookrew_abc:working'])
    expect(nextIn()).toBe(RETRY_MS)
    await beat()
    expect(nextIn()).toBe(RETRY_MS)
    feed.stop()
  })

  it('says every state again when herdr is back, with the panes\' names read anew', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'working')
    const { feed, said, beat } = await feedOn(herdr)
    herdr.gone()
    await beat()
    await beat()
    // Another server: the pane that was w1:p1 is w3:p1 there, and w1:p1 is somebody else's.
    herdr.back().close('w1:p1').pane('w3:p1', 'cookrew_abc').say('w3:p1', 'idle').pane('w1:p1', 'cookrew_other').say('w1:p1', 'done')
    const names = herdr.times('pane list')
    await beat()
    expect(herdr.times('pane list')).toBe(names + 1)
    expect(feed.connected).toBe(true)
    expect(feed.statusFor('cookrew_abc')).toBe('idle')
    expect(feed.statusFor('cookrew_other')).toBe('done')
    expect(said.slice(1).sort()).toEqual(['cookrew_abc:idle', 'cookrew_other:done'])
    feed.stop()
  })

  it('takes an answer that is not a listing as no answer, not as "no agents"', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'working')
    const { feed, said, beat } = await feedOn(herdr)
    herdr.garble('agent list', REFUSAL)
    await beat()
    expect(feed.statusFor('cookrew_abc')).toBe('working')
    expect(said).toEqual(['cookrew_abc:working'])
    await beat()
    expect(feed.statusFor('cookrew_abc')).toBeNull()
    expect(said).toEqual(['cookrew_abc:working'])
    feed.stop()
  })

  it('takes a listing of nobody as the truth: every state is withdrawn', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'working')
    const { feed, said, beat } = await feedOn(herdr)
    herdr.release('w1:p1')
    await beat()
    expect(feed.statusFor('cookrew_abc')).toBeNull()
    expect(said).toEqual(['cookrew_abc:working', 'cookrew_abc:-'])
    expect(feed.connected).toBe(true)
    feed.stop()
  })

  it('takes no state from an answer whose pane names could not be read', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle')
    const { feed, said, beat } = await feedOn(herdr)
    herdr.pane('w1:p2', 'b').say('w1:p2', 'working').garble('pane list', 'garbage')
    await beat()
    expect(said).toEqual(['a:idle'])
    expect(feed.statusFor('b')).toBeNull()
    herdr.garble('pane list', null)
    await beat()
    expect(feed.statusFor('b')).toBe('working')
    feed.stop()
  })

  it('a refresh made while herdr was away is kept by the first look that is answered', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle')
    const { feed, said, beat } = await feedOn(herdr)
    said.length = 0
    herdr.gone()
    feed.refresh()
    await feed.whenLooked()
    expect(said).toEqual([])
    herdr.back()
    await beat()
    expect(said).toEqual(['a:idle'])
    feed.stop()
  })
})

describe('stopping', () => {
  it('forgets every state and looks no more', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'working')
    const { feed, nextIn } = await feedOn(herdr)
    feed.stop()
    expect(feed.statusFor('a')).toBeNull()
    expect(feed.connected).toBe(false)
    expect(nextIn()).toBeNull()
    const asked = herdr.asked.length
    feed.refresh()
    feed.refreshSoon()
    await Promise.resolve()
    await feed.whenLooked()
    expect(herdr.asked.length).toBe(asked)
  })

  it('drops an answer that comes after it', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle')
    const { feed, said, nextIn } = await feedOn(herdr)
    said.length = 0
    const free = herdr.hold()
    herdr.say('w1:p1', 'working')
    feed.refresh()
    feed.stop()
    free()
    await feed.whenLooked()
    expect(feed.statusFor('a')).toBeNull()
    expect(said).toEqual([])
    expect(nextIn()).toBeNull()
  })

  it('started again while an old answer is still out, takes a new one', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle')
    const { feed, said } = await feedOn(herdr)
    said.length = 0
    const free = herdr.hold()
    feed.refresh()
    feed.stop()
    herdr.say('w1:p1', 'blocked')
    feed.start()
    free()
    await feed.whenLooked()
    expect(feed.statusFor('a')).toBe('blocked')
    expect(said).toEqual(['a:blocked'])
    feed.stop()
  })

  it('started again, reads the panes\' names anew', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'old').say('w1:p1', 'idle')
    const { feed } = await feedOn(herdr)
    feed.stop()
    herdr.close('w1:p1').pane('w1:p1', 'new').say('w1:p1', 'idle')
    feed.start()
    await feed.whenLooked()
    expect(feed.statusFor('new')).toBe('idle')
    expect(feed.statusFor('old')).toBeNull()
    feed.stop()
  })

  it('owes a later start nothing: one look, not the one asked for before the stop as well', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle')
    const { feed } = await feedOn(herdr)
    const free = herdr.hold()
    feed.refresh()
    feed.refresh()
    feed.stop()
    free()
    await feed.whenLooked()
    const before = herdr.times('agent list')
    feed.start()
    await feed.whenLooked()
    expect(herdr.times('agent list')).toBe(before + 1)
    feed.stop()
  })

  it('does not hold the process open between two looks', async () => {
    const herdr = new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'idle')
    const timers = vi.spyOn(globalThis, 'setTimeout')
    try {
      const feed = new HerdrStatusFeed({ ask: herdr.ask })
      feed.start()
      await feed.whenLooked()
      const timer = timers.mock.results.at(-1)?.value as NodeJS.Timeout
      expect(timers.mock.calls.at(-1)?.[1]).toBe(REST_MS)
      expect(timer.hasRef()).toBe(false)
      feed.stop()
    } finally {
      timers.mockRestore()
    }
  })
})

describe('the process-wide feed', () => {
  afterEach(() => setStatusFeed(null))

  it('answers null with no feed, and from the feed once there is one', async () => {
    expect(statusFeed()).toBeNull()
    expect(agentStatus('cookrew_abc')).toBeNull()
    const { feed } = await feedOn(new FakeHerdr().pane('w1:p1', 'cookrew_abc').say('w1:p1', 'blocked'))
    setStatusFeed(feed)
    expect(statusFeed()).toBe(feed)
    expect(agentStatus('cookrew_abc')).toBe('blocked')
    expect(agentStatus('cookrew_never')).toBeNull()
  })

  it('stops the feed it replaces', async () => {
    const first = await feedOn(new FakeHerdr().pane('w1:p1', 'a').say('w1:p1', 'working'))
    setStatusFeed(first.feed)
    setStatusFeed(null)
    expect(first.feed.statusFor('a')).toBeNull()
    expect(first.nextIn()).toBeNull()
  })
})
