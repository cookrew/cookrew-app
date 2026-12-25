// Words a person sent that stayed in the agent's box: the Enter is pressed once more when it is
// proven to send those words and nothing else, and otherwise the person gets them back (2026-12-25).

import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { ProducerLease } from '../src/main/producer-lease'
import type { PtySession } from '../src/main/pty'
import { StuckSends, leftWords } from '../src/main/stuck-send'
import { TurnTracker } from '../src/main/turn-tracker'
import type { TerminalActivity } from '../src/shared/turn'

const RULE = '─'.repeat(60)
const HINT = '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
const screenOf = (box: string[]): string => ['⏺ ready', '', RULE, ...box, RULE, HINT].join('\n')
const SENT = 'say what is missing on the second page'
const STUCK = screenOf([`❯\u00a0${SENT}`, ''])
const UNREAD = screenOf([`❯\u00a0${SENT}`])
const EMPTY = screenOf(['❯\u00a0'])

class FakeSession extends EventEmitter {
  readonly terminalId = 'agent-1'
  readonly sessionName = 'cookrew_agent-1'
  readonly command = 'claude'
  fullText = (): string => ''
  viewportText = (): string => ''
  idleFor = (): number => 0
}

function world(screens: string[], free = true, mirror = STUCK) {
  const lease = new ProducerLease()
  const tracker = new TurnTracker(async () => null, null, lease)
  const session = new FakeSession()
  tracker.track(session as unknown as PtySession, true)
  const said: string[] = []
  const told: string[] = []
  let timers: Array<{ run: () => void }> = []
  let reads = 0
  let during: (() => void) | null = null
  const stuck = new StuckSends({
    screen: async () => {
      const screen = screens[Math.min(reads, screens.length - 1)]
      reads += 1
      during?.()
      return screen
    },
    free: () => (free ? { mirror } : null),
    enter: async () => {
      said.push('enter')
      session.emit('input', '\r')
    },
    left: (id, sent) => {
      said.push('left')
      const back = tracker.takeBackSent(id, sent)
      told.push(leftWords(back))
      return back
    },
    gone: (id) => {
      said.push('gone')
      tracker.dropDraft(id)
    },
    after: (_ms, run) => {
      const timer = { run }
      timers.push(timer)
      return () => {
        timers = timers.filter((one) => one !== timer)
      }
    }
  })
  tracker.on('typed', ({ terminalId }) => stuck.typed(terminalId))
  tracker.on('owner-sent', ({ terminalId, sent }) => stuck.sent(terminalId, sent))
  return {
    said,
    told,
    detach: () => tracker.untrack('agent-1'),
    reads: () => reads,
    waiting: () => timers.length,
    duringRead: (run: () => void) => {
      during = run
    },
    type: (data: string, source?: 'dispatch') => session.emit('input', data, source),
    async tick() {
      const due = timers
      timers = []
      for (const timer of due) timer.run()
      await new Promise((resolve) => setImmediate(resolve))
    },
    activity: () => tracker.list().find((one) => one.terminalId === 'agent-1') as TerminalActivity,
    composing: () => tracker.ownerComposing('agent-1'),
    end: () => tracker.disposeAll()
  }
}

describe('a send that stayed in the box', () => {
  it('is read once when the words went', async () => {
    const w = world([EMPTY])
    w.type(SENT)
    w.type('\r')
    await w.tick()
    expect([w.reads(), w.waiting(), w.said]).toEqual([1, 0, []])
    w.end()
  })

  it('is finished with one Enter when the first became a line break', async () => {
    const w = world([STUCK, EMPTY])
    w.type(SENT)
    w.type('\r')
    await w.tick()
    await w.tick()
    expect(w.said).toEqual(['enter'])
    expect(w.waiting()).toBe(0)
    w.end()
  })

  it('gets no second Enter while the first may still be unread, nor over a question or a delivery', async () => {
    for (const w of [world([UNREAD]), world([STUCK], false)]) {
      w.type(SENT)
      w.type('\r')
      for (let i = 0; i < 3; i += 1) await w.tick()
      expect(w.said).toEqual(['left'])
      w.end()
    }
  })

  it('gets no second Enter when the screen has moved on since the pane was read', async () => {
    const question = ['Allow this command?', '❯ 1. Yes', '  2. No', 'Enter to confirm · Esc to cancel'].join('\n')
    for (const mirror of [question, EMPTY, UNREAD]) {
      const w = world([STUCK], true, mirror)
      w.type(SENT)
      w.type('\r')
      await w.tick()
      expect(w.said).toEqual([])
      w.end()
    }
  })

  it('is let be once anything is typed, before the look or during it', async () => {
    const before = world([STUCK])
    before.type(SENT)
    before.type('\r')
    before.type('x')
    await before.tick()
    expect([before.reads(), before.said]).toEqual([0, []])
    before.end()

    const during = world([STUCK])
    during.type(SENT)
    during.type('\r')
    during.duringRead(() => during.type('\x1b'))
    await during.tick()
    await during.tick()
    expect(during.said).toEqual([])
    during.end()
  })

  it('is still looked at when the person only scrolls', async () => {
    const w = world([STUCK, EMPTY])
    w.type(SENT)
    w.type('\r')
    w.type('\x1b[<64;10;10M')
    await w.tick()
    expect(w.said).toEqual(['enter'])
    w.end()
  })

  it('comes back as the draft when it cannot be finished, pressed only once', async () => {
    const w = world([STUCK])
    w.type(SENT)
    w.type('\r')
    for (let i = 0; i < 3; i += 1) await w.tick()
    expect(w.said).toEqual(['enter', 'left'])
    expect(w.activity()).toMatchObject({ pendingInput: SENT, unsent: true })
    expect(w.composing()).toBe(true)
    w.type('\r')
    expect(w.activity().pendingInput).toBeNull()
    expect(w.activity().unsent).toBeUndefined()
    expect(w.composing()).toBe(false)
    w.end()
  })

  it('says they are back in the box only when they are', async () => {
    const back = world([UNREAD])
    const away = world([UNREAD])
    for (const w of [back, away]) {
      w.type(SENT)
      w.type('\r')
    }
    away.detach()
    for (let i = 0; i < 3; i += 1) await Promise.all([back.tick(), away.tick()])
    expect(back.told).toEqual([expect.stringContaining('back in the box')])
    expect(away.told).toEqual([expect.stringContaining("still in the agent's own input box")])
    // Nothing was given back, so nothing is watched to be taken away again.
    expect([back.waiting(), away.waiting()]).toEqual([1, 0])
    back.end()
    away.end()
  })

  it('stops being a draft when an agent that was only stalled takes it after all', async () => {
    const w = world([UNREAD, UNREAD, UNREAD, UNREAD, EMPTY])
    w.type(SENT)
    w.type('\r')
    for (let i = 0; i < 5; i += 1) await w.tick()
    expect(w.said).toEqual(['left', 'gone'])
    expect(w.composing()).toBe(false)
    expect(w.waiting()).toBe(0)
    w.end()
  })

  it('gets no second Enter when the words end in a line break of their own', async () => {
    const w = world([STUCK])
    w.type(`${SENT}\n`)
    w.type('\r')
    for (let i = 0; i < 3; i += 1) await w.tick()
    expect(w.said).toEqual(['left'])
    w.end()
  })
})
