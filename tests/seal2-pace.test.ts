// WHAT STANDS ON A SEALED SESSION'S LINE (seal2/pace.ts, turns.ts). One ordered line of
// records, and a megabyte of each answer sealed ahead of its reader: at 100 KB/s a small
// answer waited ten seconds behind a big one, and a live picture's frames eleven
// (measured 2026-12-27 through the real relay and terminus).
import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createRecordReader } from '../src/shared/canvas-seal-wire'
import { createSeal2Connection, type Seal2Connection, type Seal2Stream } from '../src/shared/seal2/connection'
import { createSealPace, PACE_MIN, PACE_QUEUE_MS, PACE_START } from '../src/shared/seal2/pace'
import { createSeal2Session } from '../src/shared/seal2/records'
import { createTurns, type StreamFrame } from '../src/shared/seal2/turns'

const KB = 1024
const data = (stream: number, bytes: number): StreamFrame => ({ kind: 'data', stream, data: new Uint8Array(bytes) })
const end = (stream: number): StreamFrame => ({ kind: 'end', stream })

describe('the turns of the streams', () => {
  it('are fair by bytes: who asks for little goes ahead, who asks for all gets the rest', () => {
    const turns = createTurns()
    for (let n = 0; n < 40; n += 1) turns.add(data(1, 16 * KB))
    const order: number[] = []
    // A frame of 2 KB comes with every piece of the big one.
    for (let n = 0; n < 40; n += 1) {
      turns.add(data(3, 2 * KB))
      for (let sent = 0; sent < 18 * KB; ) {
        const frame = turns.next()
        if (frame === undefined) break
        order.push(frame.stream)
        sent += frame.kind === 'data' ? frame.data.length : 0
      }
    }
    // Never more than one frame waiting: it goes at once, or behind the piece being sent.
    expect(turns.waiting(3)).toBeLessThanOrEqual(2 * KB)
    // And the big one lost nothing but the frames' own bytes.
    expect(order.filter((stream) => stream === 1).length).toBeGreaterThanOrEqual(36)
  })

  it('starve nobody: two that want everything share it, and a small one that never stops cannot hold them', () => {
    const turns = createTurns()
    for (let n = 0; n < 100; n += 1) {
      turns.add(data(1, 16 * KB))
      turns.add(data(3, 16 * KB))
      for (let m = 0; m < 16; m += 1) turns.add(data(5, 1 * KB))
    }
    const had = new Map<number, number>()
    for (let n = 0, sent = 0; sent < 960 * KB; n += 1) {
      const frame = turns.next() as Extract<StreamFrame, { kind: 'data' }>
      had.set(frame.stream, (had.get(frame.stream) ?? 0) + frame.data.length)
      sent += frame.data.length
    }
    for (const stream of [1, 3, 5]) expect((had.get(stream) ?? 0) / (320 * KB)).toBeCloseTo(1, 0.8)
  })

  it('keep a stream in its own order, its end last, and forget one that ended another way', () => {
    const turns = createTurns()
    turns.add(data(1, 10))
    turns.add(data(1, 20))
    turns.add(end(1))
    turns.add(data(3, 5))
    turns.drop(3)
    const said: string[] = []
    for (let frame = turns.next(); frame !== undefined; frame = turns.next()) said.push(`${frame.stream}:${frame.kind === 'data' ? frame.data.length : 'end'}`)
    expect(said).toEqual(['1:10', '1:20', '1:end'])
    expect(turns.empty()).toBe(true)
  })

  it('give no credit for having been away', () => {
    const turns = createTurns()
    for (let n = 0; n < 100; n += 1) turns.add(data(1, 16 * KB))
    for (let n = 0; n < 50; n += 1) turns.next()
    for (let n = 0; n < 50; n += 1) turns.add(data(3, 16 * KB))
    const order = Array.from({ length: 20 }, () => turns.next()?.stream)
    expect(order.filter((stream) => stream === 1).length).toBeGreaterThanOrEqual(9)
  })
})

interface Line {
  /** Bytes a ms, ms one way, and how many ms apart the far end's ACKs leave at least. */
  rate: number
  readonly oneWay: number
  readonly every: number
}

/** A sender with more to send than it may, on a line with a clock of its own. */
function sender(line: Line) {
  let at = 0
  const pace = createSealPace(() => at, 8 * KB * KB)
  const flying: { readonly seq: number; readonly bytes: number; readonly arrives: number }[] = []
  const acks: { readonly next: number; readonly bytes: number; readonly at: number }[] = []
  let seq = 0
  let free = 0
  let out = 0
  let nextAck = 0
  return {
    pace,
    line,
    /** Lets so many ms pass: the bytes acknowledged, and how long the line needs for what stands on it. */
    run(ms: number) {
      let moved = 0
      for (const until = at + ms; at < until; at += 1) {
        const arrived = at >= nextAck ? flying.filter((one) => one.arrives <= at) : []
        if (arrived.length > 0) {
          flying.splice(0, arrived.length)
          acks.push({ next: arrived[arrived.length - 1].seq + 1, bytes: arrived.reduce((sum, one) => sum + one.bytes, 0), at: at + line.oneWay })
          nextAck = at + line.every
        }
        for (; acks.length > 0 && acks[0].at <= at; acks.shift()) {
          out -= acks[0].bytes
          moved += acks[0].bytes
          pace.acknowledged(acks[0].next)
        }
        for (; out < pace.window(); seq += 1) {
          const bytes = pace.piece()
          pace.sent(seq, bytes, true)
          out += bytes
          free = Math.max(free, at) + bytes / line.rate
          flying.push({ seq, bytes, arrives: free + line.oneWay })
        }
      }
      return { moved, stands: out / line.rate }
    }
  }
}

describe('the pace', () => {
  // KB/s, ms one way, and how far apart the far end's ACKs come.
  it.each([
    [22, 325, 650], [22, 325, 100], [100, 325, 650], [100, 325, 100], [400, 325, 650], [400, 60, 120], [2000, 100, 100], [20_000, 2, 20]
  ])('at %i KB/s, %i ms away, ACKs %i ms apart, keeps the line full and little more on it', (kbps, oneWay, every) => {
    const on = sender({ rate: (kbps * KB) / 1000, oneWay, every })
    on.run(20_000)
    const { moved, stands } = on.run(20_000)
    expect(moved / (on.line.rate * 20_000)).toBeGreaterThan(0.9)
    // The way there and back, the wait for an ACK and a quarter second, twice at most (a line never empty
    // is never seen at its quickest), and the least window. A megabyte was 47 s at 22 KB/s.
    expect(stands).toBeLessThan(2 * (2 * oneWay + every + PACE_QUEUE_MS) + PACE_MIN / on.line.rate)
  })

  it('follows a line that turned slow, and one that turned quick', () => {
    const on = sender({ rate: 400, oneWay: 100, every: 200 })
    on.run(20_000)
    const quick = on.pace.window()
    on.line.rate = 40
    on.run(20_000)
    expect(on.pace.window()).toBeLessThan(quick / 4)
    on.line.rate = 400
    on.run(20_000)
    expect(on.pace.window()).toBeGreaterThan(quick / 2)
  })

  it('learns nothing from a session that asks for little, and starts again on another line', () => {
    let at = 0
    const quiet = createSealPace(() => at, 8 * KB * KB)
    for (let seq = 0; seq < 200; seq += 1) {
      quiet.sent(seq, 500, false)
      at += 650
      quiet.acknowledged(seq + 1)
    }
    expect(quiet.window()).toBe(PACE_START)
    const on = sender({ rate: 22, oneWay: 325, every: 650 })
    on.run(20_000)
    expect(on.pace.window()).toBeLessThan(PACE_START / 2)
    on.pace.reset()
    expect(on.pace.window()).toBe(PACE_START)
  })
})

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Two real ends of a session with a line of `rate` bytes a ms from the machine to the caller. */
function twoEnds(paced: boolean, rate: number, serve: (stream: Seal2Stream) => void) {
  const [up, down] = [randomBytes(32), randomBytes(32)]
  const cut = (wire: Uint8Array) => createRecordReader().push(wire)
  let free = 0
  const machine: Seal2Connection = createSeal2Connection({
    session: createSeal2Session('s', down, up, 'toInitiator'), role: 'responder', paced, onStream: serve,
    send: (wire) => {
      free = Math.max(free, performance.now()) + wire.length / rate
      setTimeout(() => void caller.receive(cut(wire)), free - performance.now() + 20)
    }
  })
  const caller: Seal2Connection = createSeal2Connection({
    session: createSeal2Session('s', up, down, 'toResponder'), role: 'initiator',
    send: (wire) => void setTimeout(() => void machine.receive(cut(wire)), 20)
  })
  return { machine, caller }
}

async function readAll(stream: Seal2Stream): Promise<Buffer> {
  const parts: Uint8Array[] = []
  for await (const part of stream.readable as unknown as AsyncIterable<Uint8Array>) parts.push(part)
  return Buffer.concat(parts)
}

const BIG = randomBytes(600 * KB)
const answering = (stream: Seal2Stream): void => {
  stream.respond(200)
  const writer = stream.writable.getWriter()
  void writer.write(stream.fields.big === '1' ? new Uint8Array(BIG) : new Uint8Array(100)).then(() => writer.close()).catch(() => undefined)
}
const asking = (caller: Seal2Connection, big: boolean): Seal2Stream => {
  const stream = caller.openStream('http', { big: big ? '1' : '0' })
  void stream.writable.close()
  return stream
}

describe('a session on a full line', () => {
  it('answers something small long before the big answer ahead of it, which comes whole and no later', async () => {
    const timed = async (paced: boolean) => {
      const { machine, caller } = twoEnds(paced, 300, answering) // 300 KB/s: the big one takes 2 s
      const began = performance.now()
      const big = readAll(asking(caller, true)).then((body) => ({ body, ms: performance.now() - began }))
      await sleep(600)
      const asked = performance.now()
      await readAll(asking(caller, false))
      const small = performance.now() - asked
      const { body, ms } = await big
      expect(createHash('sha256').update(body).digest('hex')).toBe(createHash('sha256').update(BIG).digest('hex'))
      machine.close('test over')
      caller.close('test over')
      return { small, big: ms }
    }
    const [before, after] = [await timed(false), await timed(true)]
    expect(after.small, `${JSON.stringify({ before, after })}`).toBeLessThan(before.small * 0.7)
    expect(after.big).toBeLessThan(before.big * 1.25)
  }, 20_000)

  it('sends nothing more of a stream the caller let go, and goes on', async () => {
    const { machine, caller } = twoEnds(true, 100, answering)
    const big = asking(caller, true)
    await big.head
    await sleep(100)
    big.abort()
    await sleep(100)
    const sealed = machine.stats().sent
    await sleep(500)
    expect(machine.stats().sent - sealed).toBeLessThan(5)
    expect((await readAll(asking(caller, false))).length).toBe(100)
    machine.close('test over')
    caller.close('test over')
  }, 20_000)

  it('said goodbye to, finishes what still waits its turn before it closes', async () => {
    const { machine, caller } = twoEnds(true, 1_000, answering)
    const big = asking(caller, true)
    await big.head
    machine.goaway('closing')
    expect((await readAll(big)).equals(BIG)).toBe(true)
    for (let n = 0; n < 100 && !machine.closed; n += 1) await sleep(20)
    expect(machine.closed).toBe(true)
  }, 20_000)
})
