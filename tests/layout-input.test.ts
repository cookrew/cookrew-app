// The finger replayed at its own timing, pipelined, with the echo (main/layout/layout-input.ts).
import { describe, expect, it } from 'vitest'
import { LAYOUT_LATE_MS, LayoutInput } from '../src/main/layout/layout-input'

interface Sent {
  readonly method: string
  readonly params: Record<string, unknown>
  readonly at: number
}

function rig(options: { allowed?: () => boolean; answer?: 'now' | 'never'; gen?: () => number | null } = {}) {
  let clock = 1000
  const timers: { due: number; run: () => void }[] = []
  const sent: Sent[] = []
  const answers: (() => void)[] = []
  const scrolls: number[] = []
  let refused = 0
  const input = new LayoutInput({
    send: (method, params) => {
      sent.push({ method, params, at: clock })
      if (options.answer === 'never') return new Promise((resolve) => answers.push(() => resolve(undefined)))
      return Promise.resolve()
    },
    scrollTo: async (y) => {
      scrolls.push(y)
      return y
    },
    allowed: options.allowed ?? (() => true),
    ...(options.gen ? { gen: options.gen } : {}),
    onRefused: () => void (refused += 1),
    platform: 'linux',
    now: () => clock,
    schedule: (run, ms) => {
      const timer = { due: clock + ms, run }
      timers.push(timer)
      return () => void timers.splice(timers.indexOf(timer), 1)
    }
  })
  const advance = (ms: number): void => {
    const end = clock + ms
    for (;;) {
      timers.sort((a, b) => a.due - b.due)
      const next = timers[0]
      if (!next || next.due > end) break
      timers.shift()
      clock = Math.max(clock, next.due)
      next.run()
    }
    clock = end
  }
  return { input, sent, scrolls, advance, answers, refused: () => refused, flush: () => new Promise((r) => setTimeout(r, 0)) }
}

describe('a card an agent takes, a finger from another document, and a hostile phone', () => {
  it('a finger meant for another document lands on nothing', async () => {
    const r = rig({ gen: () => 7 })
    await r.input.handle({ t: 'ldown', seq: 1, kind: 'touch', x: 10, y: 10, sy: 0, gen: 6 })
    await r.input.handle({ t: 'ltext', seq: 2, text: 'x', gen: 6 })
    expect(r.sent).toEqual([])
    await r.input.handle({ t: 'ldown', seq: 3, kind: 'touch', x: 10, y: 10, sy: 0, gen: 7 })
    expect(r.sent.map((m) => m.params.type)).toEqual(['touchStart'])
  })

  it('a gesture is cancelled when the card is taken mid-gesture', async () => {
    let allow = true
    const r = rig({ allowed: () => allow })
    await r.input.handle({ t: 'ldown', seq: 1, kind: 'touch', x: 10, y: 10, sy: 0 })
    allow = false
    await r.input.handle({ t: 'lmove', pts: [{ t: 16, x: 20, y: 10, seq: 2 }] })
    r.advance(100)
    expect(r.sent.map((m) => m.params.type)).toEqual(['touchStart', 'touchCancel'])
  })

  it('the phone scroll is gated (never on a taken card) and rate-limited', async () => {
    let allow = false
    const r = rig({ allowed: () => allow })
    await r.input.handle({ t: 'lscroll', y: 100 })
    expect(r.scrolls).toEqual([])
    allow = true
    await r.input.handle({ t: 'lscroll', y: 120 })
    await r.input.handle({ t: 'lscroll', y: 200 })
    expect(r.scrolls).toEqual([120])
    r.advance(100)
    await r.input.handle({ t: 'lscroll', y: 300 })
    expect(r.scrolls).toEqual([120, 300])
  })

  it('the queue is bounded and points far in the future are dropped', async () => {
    const r = rig({ answer: 'never' })
    await r.input.handle({ t: 'ldown', seq: 1, kind: 'touch', x: 0, y: 0, sy: 0 })
    const pts = Array.from({ length: 64 }, (_, i) => ({ t: 16 * (i + 1), x: i, y: 0, seq: i + 2 }))
    for (let batch = 0; batch < 20; batch += 1) await r.input.handle({ t: 'lmove', pts: pts.map((p) => ({ ...p, seq: p.seq + batch * 64 })) })
    await r.input.handle({ t: 'lmove', pts: [{ t: 600_000, x: 1, y: 0, seq: 9999 }] })
    r.advance(5_000)
    expect(r.sent.filter((m) => m.params.type === 'touchMove').length).toBeLessThanOrEqual(512)
    expect(r.sent.some((m) => m.params.type === 'touchMove' && (m.params.x as number) === 1)).toBe(false)
  })
})

describe('replay timing', () => {
  it('moves are dispatched at the phone spacing, as touch, in viewport coordinates', async () => {
    const r = rig()
    await r.input.handle({ t: 'ldown', seq: 1, kind: 'touch', x: 50, y: 300, sy: 200 })
    await r.input.handle({ t: 'lmove', pts: [16, 33, 50].map((t, i) => ({ t, x: 50 + i * 10, y: 300, seq: 2 + i })) })
    await r.input.handle({ t: 'lup', seq: 5, t0: 66, x: 80, y: 300 })
    r.advance(200)
    expect(r.sent.map((s) => s.params.type)).toEqual(['touchStart', 'touchMove', 'touchMove', 'touchMove', 'touchEnd'])
    expect(r.sent.map((s) => s.at - r.sent[0].at)).toEqual([0, 16, 33, 50, 66])
    expect(r.sent[0].params.touchPoints).toEqual([{ x: 50, y: 100, id: 1 }])
    await r.flush()
    expect(r.input.echo).toBe(5)
  })

  it('a backlog that arrives late is re-anchored: the spacing is kept, the delay is dropped', async () => {
    const r = rig()
    await r.input.handle({ t: 'ldown', seq: 1, kind: 'touch', x: 0, y: 0, sy: 0 })
    r.advance(300)
    await r.input.handle({ t: 'lmove', pts: [{ t: 16, x: 1, y: 0, seq: 2 }, { t: 32, x: 2, y: 0, seq: 3 }] })
    r.advance(100)
    const moves = r.sent.filter((s) => s.params.type === 'touchMove')
    expect(moves[1].at - moves[0].at).toBe(16)
    expect(moves[0].at - r.sent[0].at).toBeGreaterThan(LAYOUT_LATE_MS)
  })

  it('commands are pipelined: the next goes before the one before is answered; echo follows answers', async () => {
    const r = rig({ answer: 'never' })
    await r.input.handle({ t: 'ldown', seq: 1, kind: 'mouse', x: 0, y: 0, sy: 0 })
    await r.input.handle({ t: 'lmove', pts: [{ t: 0, x: 1, y: 0, seq: 2 }] })
    r.advance(5)
    expect(r.sent.map((s) => s.params.type)).toEqual(['mousePressed', 'mouseMoved'])
    expect(r.input.echo).toBe(0)
    r.answers.forEach((answer) => answer())
    await r.flush()
    expect(r.input.echo).toBe(2)
  })

  it('a card an agent holds takes no gesture and no key, and says so', async () => {
    const r = rig({ allowed: () => false })
    await r.input.handle({ t: 'ldown', seq: 1, kind: 'touch', x: 0, y: 0, sy: 0 })
    await r.input.handle({ t: 'lmove', pts: [{ t: 10, x: 1, y: 0, seq: 2 }] })
    await r.input.handle({ t: 'lkey', seq: 3, key: 'Enter' })
    r.advance(100)
    expect(r.sent).toEqual([])
    expect(r.refused()).toBe(2)
  })

  it('typing is inserted text; Enter is a key with its carriage return', async () => {
    const r = rig()
    await r.input.handle({ t: 'ltext', seq: 1, text: 'héllo' })
    await r.input.handle({ t: 'lkey', seq: 2, key: 'Enter' })
    expect(r.sent[0]).toMatchObject({ method: 'Input.insertText', params: { text: 'héllo' } })
    expect(r.sent[1].params).toMatchObject({ type: 'keyDown', key: 'Enter', text: '\r' })
    expect(r.sent[2].params).toMatchObject({ type: 'keyUp', key: 'Enter' })
  })

  it('a finger still down when the session stops is lifted', async () => {
    const r = rig()
    await r.input.handle({ t: 'ldown', seq: 1, kind: 'touch', x: 0, y: 0, sy: 0 })
    r.input.stop()
    expect(r.sent.map((s) => s.params.type)).toEqual(['touchStart', 'touchCancel'])
  })
})
