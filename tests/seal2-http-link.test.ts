// THE CARRIER'S UP SIDE (seal2/http-link.ts) over a slow line. Owner 2026-11-25:
// "sealed之后整体反应变得卡顿". One POST at a time made every record sealed while
// a POST was on the line wait for its whole round trip: a request's last record
// left one round trip late, so every sealed request cost two round trips to the
// relay where a plain one costs one (tests/perf/sealed-latency.perf.ts).
//
// Several POSTs at once must not cost the relay more than that: a record that
// carries no request or answer (ack, credit, ping) never opens a POST of its own
// while one is on the line, the bytes on the line are capped, and nothing goes
// past what the Mac's inbox holds out of order (SEAL_WINDOW).
import { randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { createRecordReader, SEAL_WINDOW } from '../src/shared/canvas-seal-wire'
import { readBody, sealedFetch } from '../src/shared/seal2/http'
import { runSeal2Link, type Seal2Link, Seal2RefusedError, shakeHandsOverHttp, UP_BYTES_IN_FLIGHT, UP_GATHER_MAX_MS, UP_GATHER_MS, UP_IN_FLIGHT, UP_SEQ_SPAN } from '../src/shared/seal2/http-link'
import { createSeal2Session } from '../src/shared/seal2/records'
import { longAnswer } from './support/long-answer'
import { farLine, slowLine } from './support/seal2-slow-line'

const session = () => createSeal2Session('s-test', randomBytes(32), randomBytes(32), 'toResponder')
const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const seqsOf = (body: Uint8Array): number[] => createRecordReader().push(body).map((record) => record.seq)
const seqsOn = (line: ReturnType<typeof slowLine>): number[] => line.ups.flatMap((up) => seqsOf(up.body))

/**
 * Sealing is the platform's cipher on its own threads, so how long it takes is the machine's: on a
 * loaded CI runner any fixed wait is sometimes too short. A test waits for what it then checks,
 * to a deadline past which the check itself says what is wrong.
 */
const WAIT_MS = 3_000
const until = async (what: () => boolean): Promise<void> => {
  for (const deadline = Date.now() + WAIT_MS; !what() && Date.now() < deadline; ) await settle(5)
}

/**
 * Every record handed to the link is sealed, and what the link does with it has been done: a
 * record that may open a POST waits UP_GATHER_MS for the rest of its burst, a timer set when it
 * was sealed, so before the one set here (timers fire in the order they fall due). The fake line
 * shows a POST the moment it is sent.
 */
async function sealedAndGathered(link: Seal2Link): Promise<void> {
  await until(() => link.connection.stats().queued === 0)
  await settle(UP_GATHER_MS)
}
const url = (path: string): string => `https://relay.test${path}`
const quietly = (promise: Promise<unknown>): void => void promise.catch(() => undefined)
const get = (link: Seal2Link, path: string): void => quietly(sealedFetch(link.connection, { method: 'GET', path }))

/** A request body of many small chunks: one record each. */
const chunked = (count: number, size = 4, pause: (n: number) => number = () => 0): ReadableStream<Uint8Array> => {
  let n = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (n === count) return controller.close()
      const wait = pause(n)
      if (wait > 0) await settle(wait)
      const chunk = new Uint8Array(size)
      new DataView(chunk.buffer).setUint32(0, n)
      controller.enqueue(chunk)
      n += 1
    }
  })
}

/** Answers what is on the line, round after round, until every record the link sealed has gone up and been answered. */
async function answerAll(line: ReturnType<typeof slowLine>, link: Seal2Link, status = 204): Promise<void> {
  const allUp = (): boolean => link.connection.stats().queued === 0 && new Set(seqsOn(line)).size === link.connection.stats().sent
  for (const deadline = Date.now() + WAIT_MS; !(line.open().length === 0 && allUp()) && Date.now() < deadline; ) {
    for (const up of line.open()) up.answer(status)
    await settle(5)
  }
}

const inOrderOnce = (sent: number[]): void => {
  expect(new Set(sent).size).toBe(sent.length)
  expect(sent).toEqual(Array.from({ length: sent.length }, (_, n) => n))
}

let link: Seal2Link | null = null
let farEnd: { close(): void } | null = null
afterEach(() => {
  link?.close()
  link = null
  farEnd?.close()
  farEnd = null
})

describe('the sealed carrier, sending up over a slow line', () => {
  it('a record sealed while a POST is on the line leaves at once, in a POST of its own', async () => {
    const line = slowLine()
    link = runSeal2Link({ url, fetchFn: line.fetchFn, retryMs: 20 }, session())
    get(link, '/api/a')
    await sealedAndGathered(link)
    const first = line.ups.length
    expect(first).toBeGreaterThanOrEqual(1)
    get(link, '/api/a2')
    await sealedAndGathered(link)
    // The first POST is still unanswered: what was sealed after it is already on its way.
    expect(line.ups.length).toBeGreaterThan(first)
    inOrderOnce(line.ups.flatMap((up) => seqsOf(up.body)))
    for (const up of line.ups) up.answer(204)
  })

  it('a POST the line lost goes again as the same bytes, while the others are not held back', async () => {
    const line = slowLine()
    link = runSeal2Link({ url, fetchFn: line.fetchFn, retryMs: 20 }, session())
    get(link, '/api/b')
    await sealedAndGathered(link)
    get(link, '/api/b2')
    await sealedAndGathered(link)
    const [first, ...rest] = line.ups
    expect(rest.length).toBeGreaterThan(0)
    const firstSeqs = seqsOf(first.body)
    for (const up of rest) up.answer(204)
    first.answer(502)
    await until(() => line.ups.length > rest.length + 1)
    const again = line.ups.slice(rest.length + 1).find((up) => seqsOf(up.body)[0] === firstSeqs[0])
    expect(again).toBeDefined()
    expect(Buffer.from(again!.body).equals(Buffer.from(first.body))).toBe(true)
    // Only the lost one went again.
    expect(line.ups.slice(rest.length + 1).every((up) => seqsOf(up.body)[0] === firstSeqs[0])).toBe(true)
    await answerAll(line, link)
  })

  it('"ahead" is slow down, not a failure: the same bytes go again however often it is said', async () => {
    const line = slowLine()
    link = runSeal2Link({ url, fetchFn: line.fetchFn, retryMs: 5 }, session())
    get(link, '/api/ahead')
    await sealedAndGathered(link)
    get(link, '/api/ahead2')
    await sealedAndGathered(link)
    const first = line.ups[0]
    const second = line.ups[1]
    second.answer(204)
    // Past UP_TRIES (6): a 409 never counts as a try.
    for (let round = 0, at = first; round < 9; round += 1) {
      const seen = line.ups.length
      at.answer(409)
      await until(() => line.ups.length > seen)
      expect(line.ups.length).toBe(seen + 1)
      at = line.ups[line.ups.length - 1]
      expect(Buffer.from(at.body).equals(Buffer.from(first.body))).toBe(true)
    }
    expect(link.connection.closed).toBe(false)
    await answerAll(line, link)
    expect(link.connection.closed).toBe(false)
  })

  it.each([404, 400])('after a %i nothing more goes up: not what was waiting, not a retry of the rest', async (status) => {
    const line = slowLine()
    link = runSeal2Link({ url, fetchFn: line.fetchFn, retryMs: 20 }, session())
    for (let n = 0; n < UP_IN_FLIGHT + 2; n += 1) {
      get(link, `/api/q-${n}`)
      await sealedAndGathered(link)
    }
    // The line is full: two requests wait their turn.
    expect(line.ups.length).toBe(UP_IN_FLIGHT)
    line.ups[0].answer(status)
    // The session ends before the POST's end lets the link put anything more on the line (the fake line shows it at once).
    await until(() => link!.connection.closed)
    expect(link.connection.closed).toBe(true)
    expect(line.ups.length).toBe(UP_IN_FLIGHT)
    for (const up of line.open()) up.answer(502)
    // A window, not a wait for something: past the longest pause before a retry, nothing went again.
    await settle(150)
    expect(line.ups.length).toBe(UP_IN_FLIGHT)
  })
})

// A page opening on a slow CPU (macos-latest, 2026-12-07 traces): eight requests' records were
// sealed 11-70 ms after the first (5-14 ms apart), the gather window waited UP_GATHER_MS from the
// first and caught one, and they left in eight POSTs; the Mac's inbox, answering in order, held
// all eight answers for the slowest. Here the cipher is made that slow: every seal first spends
// SEAL_MS of CPU, as a slow device does. A spin, not a timer: a timer's length is the platform's
// (Windows rounds setTimeout(6) up to ~15.6 ms, so 16 records took ~250 ms there, run 47710367323,
// and at 16 ms a record no gather window can join two), and a spin also holds the event loop as a
// busy CPU does. The bounds below are still computed from when each record was really sealed.
const SEAL_MS = 6
const spin = (ms: number): void => {
  for (const end = performance.now() + ms; performance.now() < end; );
}
const slowSession = (): { session: ReturnType<typeof session>; sealedAt: number[] } => {
  const real = session()
  const sealedAt: number[] = []
  const slow = new Proxy(real, {
    get(target, key) {
      if (key === 'seal') {
        return async (plain: Uint8Array) => {
          spin(SEAL_MS)
          const record = await target.seal(plain)
          sealedAt.push(Date.now())
          return record
        }
      }
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
  return { session: slow, sealedAt }
}

/**
 * The gather's own timer is a timer too: on Windows it and sealedAndGathered's settle both round to
 * ~15.6 ms, so what is on the line may lag what was sealed by a flush (14 of 16, run 47712392866),
 * and a control record sealed meanwhile waits for a POST to be answered, by design. So the POSTs are
 * counted as they stand (a late flush only makes fewer), and the records are checked after answerAll.
 */
const firstPost = (line: ReturnType<typeof slowLine>): Promise<void> => until(() => line.ups.length > 0)

describe('a burst sealed slowly still leaves together', () => {
  it('a page opening (eight requests at once) waits for the rest still being sealed, up to UP_GATHER_MAX_MS', async () => {
    const line = slowLine()
    const slow = slowSession()
    link = runSeal2Link({ url, fetchFn: line.fetchFn, retryMs: 20 }, slow.session)
    for (let n = 0; n < 8; n += 1) get(link, `/api/page-${n}`)
    await sealedAndGathered(link)
    await firstPost(line)
    const records = link.connection.stats().sent
    // Each POST waits for what is still being sealed, up to UP_GATHER_MAX_MS from its first record:
    // about one POST per UP_GATHER_MAX_MS of the sealing it really took, plus the last; never one per record.
    const span = slow.sealedAt[slow.sealedAt.length - 1] - slow.sealedAt[0]
    const bound = Math.ceil(span / UP_GATHER_MAX_MS) + 1
    expect(line.ups.length, `POSTs: ${line.ups.length} for ${records} records sealed over ${span} ms`).toBeLessThanOrEqual(bound)
    expect(line.ups.length).toBeLessThan(records)
    await answerAll(line, link)
    inOrderOnce(seqsOn(line))
    expect(new Set(seqsOn(line)).size).toBe(link.connection.stats().sent)
  })

  it('never holds the first record past UP_GATHER_MAX_MS, however long the sealing goes on', async () => {
    const line = slowLine()
    const slow = slowSession()
    link = runSeal2Link({ url, fetchFn: line.fetchFn, retryMs: 20 }, slow.session)
    for (let n = 0; n < 40; n += 1) get(link, `/api/long-${n}`)
    await sealedAndGathered(link)
    await firstPost(line)
    // Forty requests sealed one by one take hundreds of ms: the first POST leaves long before that,
    // UP_GATHER_MAX_MS after the first record was sealed (plus a timer's worth of slack).
    const firstSealed = slow.sealedAt[0]
    expect(line.ups[0].at - firstSealed, 'the first POST left this long after the first record was sealed').toBeLessThan(UP_GATHER_MAX_MS + 40)
    expect(line.ups.length).toBeGreaterThanOrEqual(2)
    inOrderOnce(seqsOn(line))
    for (const up of line.ups) up.answer(204)
  })

  it('a lone record still leaves on its own, after UP_GATHER_MS', async () => {
    const line = slowLine()
    link = runSeal2Link({ url, fetchFn: line.fetchFn, retryMs: 20 }, session())
    get(link, '/api/alone')
    await sealedAndGathered(link)
    await firstPost(line)
    expect(line.ups.length).toBe(1)
    line.ups[0].answer(204)
  })
})

describe('what the carrier costs the relay', () => {
  it('a control-only record rides the next POST, and opens one only when none is on the line', async () => {
    const line = slowLine()
    link = runSeal2Link({ url, fetchFn: line.fetchFn, retryMs: 20 }, session())
    link.connection.ping()
    await sealedAndGathered(link)
    // Nothing was on the line: it goes.
    expect(line.ups.length).toBe(1)
    for (let n = 0; n < 4; n += 1) {
      link.connection.ping()
      await sealedAndGathered(link)
    }
    // A POST is on the line: they wait for it, however far apart they were sealed.
    expect(line.ups.length).toBe(1)
    line.ups[0].answer(204)
    await until(() => line.ups.length >= 2)
    // ...and then leave together.
    expect(line.ups.length).toBe(2)
    expect(seqsOf(line.ups[1].body)).toEqual([1, 2, 3, 4])
    link.connection.ping()
    await sealedAndGathered(link)
    get(link, '/api/c')
    await sealedAndGathered(link)
    // A request does not wait: it opens a POST of its own and takes the ping ahead of it. (Its end rides
    // along when it is sealed within UP_GATHER_MS of the open, or opens one more POST: the cipher's timing.)
    expect(line.ups[1].answered()).toBe(false)
    expect(seqsOf(line.ups[2].body).slice(0, 2)).toEqual([5, 6])
    expect(line.ups.slice(2).flatMap((up) => seqsOf(up.body))).toEqual([5, 6, 7])
    inOrderOnce(seqsOn(line))
    await answerAll(line, link)
  })

  it('a streamed download over a slow line costs about one up-POST per round trip, as one at a time did', async () => {
    const oneWay = 50
    const chunk = new Uint8Array(16 * 1024).fill(3)
    const far = await farLine({
      oneWayMs: oneWay,
      onStream: (stream) => {
        stream.respond(200, {})
        void (async () => {
          const writer = stream.writable.getWriter()
          for (const until = Date.now() + 2_500; Date.now() < until; ) {
            await writer.write(chunk)
            await settle(10)
          }
          await writer.close()
        })().catch(() => undefined)
      }
    })
    farEnd = far
    link = runSeal2Link({ url, fetchFn: far.fetchFn, retryMs: 20 }, far.session)
    const started = Date.now()
    const answer = await sealedFetch(link.connection, { method: 'GET', path: '/api/download' })
    const body = await readBody(answer.body)
    const roundTrips = (Date.now() - started) / (2 * oneWay)
    // Acks every 20 ms and credit every 64 KB, while the answer streams: each a POST of its own was ~5 per round trip.
    expect(body.length).toBeGreaterThan(1024 * 1024)
    expect(far.posts()).toBeLessThanOrEqual(Math.ceil(roundTrips) + 2)
    expect(far.statuses.every((status) => status === 204)).toBe(true)
  }, 15_000)

  it('never has more than UP_BYTES_IN_FLIGHT on the line, however much is sealed', async () => {
    const line = slowLine()
    link = runSeal2Link({ url, fetchFn: line.fetchFn, retryMs: 20 }, session())
    // Four uploads of a stream window each: 4 MiB sealed, nothing answered.
    for (let n = 0; n < 4; n += 1) quietly(sealedFetch(link.connection, { method: 'POST', path: `/api/up-${n}`, body: new Uint8Array(1024 * 1024 - 64).fill(n) }))
    const onTheLine = (): number => line.open().reduce((sum, up) => sum + up.body.length, 0)
    await until(() => link!.connection.stats().queued === 0 && onTheLine() > UP_BYTES_IN_FLIGHT / 2)
    expect(onTheLine()).toBeLessThanOrEqual(UP_BYTES_IN_FLIGHT)
    expect(onTheLine()).toBeGreaterThan(UP_BYTES_IN_FLIGHT / 2)
    const before = line.ups.length
    // Answered oldest first until room opens: how the records were batched depends on timing (under load a
    // small POST can come first, and answering it frees too little for the next 1 MiB), so no one answer is
    // promised to let another go. The cap holds at every step, and something does go.
    for (let step = 0; line.ups.length <= before && line.open().length > 0 && step < 16; step += 1) {
      line.open()[0].answer(204)
      for (const deadline = Date.now() + 1000; line.ups.length <= before && Date.now() < deadline; ) await settle(20)
      expect(onTheLine()).toBeLessThanOrEqual(UP_BYTES_IN_FLIGHT)
    }
    expect(line.ups.length).toBeGreaterThan(before)
    await answerAll(line, link)
    inOrderOnce(seqsOn(line))
  })

  it('never sends a record past the span the Mac holds out of order, counted from the oldest POST not yet answered', async () => {
    expect(UP_SEQ_SPAN).toBeLessThan(SEAL_WINDOW)
    const line = slowLine()
    link = runSeal2Link({ url, fetchFn: line.fetchFn, retryMs: 20 }, session())
    // One stream, thousands of tiny records: far past the span, well under every byte limit.
    const records = 2_000 + 2 // the open, one a chunk, the end
    quietly(sealedFetch(link.connection, { method: 'POST', path: '/api/tiny', body: chunked(records - 2) }))
    // Nothing is answered: the line fills to the POSTs it may hold, or to the span, whichever the batching reaches first.
    await until(() => line.ups.length >= UP_IN_FLIGHT || Math.max(-1, ...seqsOn(line)) >= UP_SEQ_SPAN - 1)
    expect(line.ups.length).toBeGreaterThanOrEqual(1)
    expect(line.ups.length).toBeLessThanOrEqual(UP_IN_FLIGHT)
    // Every POST but the first is answered, again and again, until every record is sealed and the link
    // has put on the line all it would: the first still holds the span.
    const first = line.ups[0]
    const others = (): typeof line.ups => line.open().filter((up) => up !== first)
    const held = (): boolean => link!.connection.stats().sent === records && link!.connection.stats().queued === 0 && others().length === 0
    for (const deadline = Date.now() + WAIT_MS; !held() && Date.now() < deadline; ) {
      for (const up of others()) up.answer(204)
      await settle(5)
    }
    await sealedAndGathered(link)
    const sent = seqsOn(line)
    expect(Math.max(...sent)).toBe(UP_SEQ_SPAN - 1)
    // Once the oldest is answered the rest follows, in order and each record once.
    first.answer(204)
    await answerAll(line, link)
    const all = seqsOn(line)
    expect(Math.max(...all)).toBeGreaterThan(2_000)
    inOrderOnce(all)
  })

  it('POSTs that overtake each other reach the real inbox whole, and the body arrives in order', async () => {
    let got: Uint8Array | null = null
    const far = await farLine({
      oneWayMs: 5,
      // Every other POST is slow, so the one after it arrives first.
      upDelayMs: (n) => (n % 2 === 0 ? 60 : 5),
      onStream: (stream) => {
        void (async () => {
          got = await readBody(stream.readable)
          stream.respond(200, {})
          await stream.writable.getWriter().close()
        })().catch(() => undefined)
      }
    })
    farEnd = far
    link = runSeal2Link({ url, fetchFn: far.fetchFn, retryMs: 20 }, far.session)
    const answer = await sealedFetch(link.connection, { method: 'POST', path: '/api/upload', body: chunked(300, 4, (n) => (n % 10 === 0 ? 6 : 0)) })
    await readBody(answer.body)
    expect(answer.status).toBe(200)
    expect(far.overtakes()).toBeGreaterThan(0)
    expect(far.statuses.every((status) => status === 204)).toBe(true)
    const view = new DataView(got!.buffer, got!.byteOffset, got!.byteLength)
    expect(got!.length).toBe(300 * 4)
    expect(Array.from({ length: 300 }, (_, n) => view.getUint32(n * 4))).toEqual(Array.from({ length: 300 }, (_, n) => n))
  }, 15_000)
})

describe('what is read of an answer from a far end that has proved nothing', () => {
  const MB = 1024 * 1024
  /** A little past the 64 KB that are read of one: the piece that passed it. */
  const MOST = 64 * 1024 + 32 * 1024
  const started = (accepted: unknown[]) => ({ hello: {}, finish: async (accept: unknown) => (accepted.push(accept), null) })

  it('is a sentence of a refused hello', async () => {
    const { response, seen } = longAnswer(MB, 403, '{"error":"code replaced"}')
    const said: unknown[] = []
    const refused = shakeHandsOverHttp({ url, fetchFn: async () => response }, started([]), async (words) => {
      said.push(words)
      return new Seal2RefusedError('code', 'refused')
    })
    await expect(refused).rejects.toThrow('refused')
    expect(said).toEqual([null])
    expect(seen.taken).toBeLessThanOrEqual(MOST)
    expect(seen.letGo).toBe(true)
  })

  it('is as little of an accepted one', async () => {
    const { response, seen } = longAnswer(MB, 200, '{"session":"s","accept":{}}')
    const accepted: unknown[] = []
    await expect(shakeHandsOverHttp({ url, fetchFn: async () => response }, started(accepted), async () => new Seal2RefusedError('code', 'refused'))).rejects.toThrow('could not prove')
    expect(accepted).toEqual([undefined])
    expect(seen.taken).toBeLessThanOrEqual(MOST)
    expect(seen.letGo).toBe(true)
  })

  it('is as little of the answer to records sent up, whose status still counts', async () => {
    const answers: ReturnType<typeof longAnswer>[] = []
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/~seal/down')) return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('let go'))))
      answers.push(longAnswer(MB))
      return answers.at(-1)?.response
    }) as typeof fetch
    const link = runSeal2Link({ url, fetchFn, retryMs: 20 }, session())
    get(link, '/api/fleet')
    await until(() => answers.length > 0 && (answers[0].seen.letGo || answers[0].seen.taken >= MB))
    await settle(80)
    link.close()
    expect(answers[0].seen.taken).toBeLessThanOrEqual(MOST)
    expect(answers[0].seen.letGo).toBe(true)
    // Taken for sent: the same records did not go again.
    expect(answers).toHaveLength(1)
  })
})
