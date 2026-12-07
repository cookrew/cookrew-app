// HOW MUCH A SEALED RELAY COSTS THE PAGE, over a slow line (owner 2026-11-25:
// "sealed之后整体反应变得卡顿"). The real relay and the real carrier
// (seal2/http-link.ts), with a one-way delay on every request, answer and
// streamed chunk the phone sees, as a far relay adds. Compared with the same
// requests sent in the clear through the same relay.
import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SealTerminus } from '../../src/main/canvas-seal-terminus'
import { connectCodeId, newConnectCode } from '../../src/shared/canvas-seal'
import { startCodeHandshake } from '../../src/shared/seal2/handshake'
import { readBody, sealedFetch } from '../../src/shared/seal2/http'
import { runSeal2Link, Seal2RefusedError, shakeHandsOverHttp, type Seal2Link } from '../../src/shared/seal2/http-link'
import type { Seal2Session } from '../../src/shared/seal2/records'
import { isSealPath, loopbackDialer, routeSeal, startRelayWorld, verifyDevice, type RelayWorld } from '../support/seal2-relay-world'

/** One way, phone to relay. A relay ~650 ms away round trip is ~325 here; 150 keeps the run short. */
const ONE_WAY_MS = Number(process.env.SEAL_LAG_MS ?? 150)
const UPLOAD = Buffer.alloc(1_000_000, 7)
/** Sealed may cost this much more than plain over the same far line: the carrier's own work, not a round trip. */
const SEALED_OVER_PLAIN_MAX = 1.4

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Each chunk reaches the phone `ms` after it left the relay, in order. */
function lagged(body: ReadableStream<Uint8Array>, ms: number): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  const queue: { chunk?: Uint8Array; done: boolean; due: number }[] = []
  const waiting: { wake: (() => void) | null } = { wake: null }
  void (async () => {
    for (;;) {
      const read = await reader.read().catch(() => ({ done: true as const, value: undefined }))
      queue.push({ chunk: read.value, done: read.done, due: Date.now() + ms })
      waiting.wake?.()
      if (read.done) return
    }
  })()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (queue.length === 0) await new Promise<void>((resolve) => (waiting.wake = resolve))
      const head = queue.shift() as { chunk?: Uint8Array; done: boolean; due: number }
      const wait = head.due - Date.now()
      if (wait > 0) await sleep(wait)
      if (head.done) controller.close()
      else controller.enqueue(head.chunk as Uint8Array)
    },
    cancel: () => void reader.cancel().catch(() => undefined)
  })
}

/** The phone's fetch over a far line: the request arrives late, the answer and each chunk of it too. */
const far = (inner: typeof fetch, ms: number): typeof fetch => async (input, init) => {
  await sleep(ms)
  const answer = await inner(input, init)
  // The body is read from now, so its first chunk and the headers arrive together, one way later.
  const body = answer.body === null ? null : lagged(answer.body, ms)
  await sleep(ms)
  return new Response(body, { status: answer.status, headers: answer.headers })
}

const companion = (terminus: () => SealTerminus | undefined): Server =>
  createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host}`)
    if (isSealPath(url.pathname)) return void routeSeal(request, response, terminus())
    request.resume()
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('ok')
    })
  })

const code = newConnectCode()
let world: RelayWorld
let link: Seal2Link

beforeAll(async () => {
  const id = await connectCodeId(code)
  world = await startRelayWorld(companion, (port, mac) => ({
    codeFor: (asked) => (asked === id ? code : null),
    dial: loopbackDialer(port),
    device: { self: () => mac.signer, verify: verifyDevice, trusted: async () => false, admits: () => false },
    deviceHttp: () => false
  }))
  const deps = { url: (route: string) => `${world.prefix()}${route}`, fetchFn: far(world.capture(world.phoneSession), ONE_WAY_MS) }
  const started = await startCodeHandshake(code, { allowV1: false })
  const done = await shakeHandsOverHttp(deps, started, async () => new Seal2RefusedError('code', 'refused'))
  if (done.version !== 2) throw new Error('not v2')
  link = runSeal2Link(deps, done.session as Seal2Session)
  await sealedFetch(link.connection, { method: 'GET', path: '/api/warm' }).then((answer) => readBody(answer.body))
}, 60_000)

afterAll(async () => {
  link?.close()
  await world?.close()
})

const plainFetch = (): typeof fetch => far(world.capture(world.phoneSession), ONE_WAY_MS)

const sealedSmall = async (n: number): Promise<number> => {
  const start = Date.now()
  const answer = await sealedFetch(link.connection, { method: 'GET', path: `/api/small-${n}` })
  await readBody(answer.body)
  return Date.now() - start
}
const plainSmall = async (n: number): Promise<number> => {
  const start = Date.now()
  await (await plainFetch()(`${world.prefix()}/api/small-${n}`)).arrayBuffer()
  return Date.now() - start
}

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const report = (name: string, values: number[]): void =>
  console.log(`sealed-latency ${name} (one way ${ONE_WAY_MS} ms): median ${median(values)} ms, max ${Math.max(...values)} ms, n=${values.length}`)

/**
 * ROUNDS, SEALED AND PLAIN SIDE BY SIDE (2026-12-07). Each scenario ran sealed,
 * then plain, once, and compared the two: two samples taken at different
 * moments. A shared macos-latest runner stalls the whole VM now and then, and
 * whichever phase the stall caught lost. Debug traces on CI put every failure
 * of this file in a run whose event loop lagged 88-91 ms, and every pass at
 * 15 ms or less: the sealed requests were sealed slowly, went out in eight
 * POSTs instead of one, and the plain ones, measured a moment later on a calm
 * loop, came in on time. So a round, sealed then plain, only COUNTS when the
 * event loop stayed responsive through it (worst lag at most LAG_VALID_MS: a
 * calm runner shows 2-22 ms, the stalls that failed 51-91 ms). The FIRST round
 * that counts is judged, by the same bound as before; a stalled round is run
 * again, up to ROUNDS in all, and only if every round stalled is the least
 * stalled one judged. Never the best of several calm rounds: a carrier that is
 * slow only sometimes (one POST at a time behind an ACK, 606 ms in a calm
 * first round, 313 ms in the third) must fail when its first calm round shows
 * it. Every round is reported with its lag.
 */
const ROUNDS = 3
const LAG_VALID_MS = 40

/** The event loop's worst lag while `run` runs: a stalled runner shows here, not in the code. */
async function withLag<T>(run: () => Promise<T>): Promise<{ value: T; lagMs: number }> {
  let worst = 0
  let last = Date.now()
  const probe = setInterval(() => {
    const now = Date.now()
    worst = Math.max(worst, now - last - 5)
    last = now
  }, 5)
  try {
    return { value: await run(), lagMs: worst }
  } finally {
    clearInterval(probe)
  }
}

interface Round {
  sealed: number[]
  plain: number[]
  lagMs: number
}

/** The round to judge: the first whose loop stayed responsive; if none did, the least stalled. */
function judged<T extends { lagMs: number }>(rounds: T[]): T {
  return rounds.find((r) => r.lagMs <= LAG_VALID_MS) ?? rounds.reduce((least, r) => (r.lagMs < least.lagMs ? r : least))
}

/** Rounds of `sealed` then `plain`, each reported, until one counts (see ROUNDS). */
async function judgedRound(name: string, sealed: (round: number) => Promise<number[]>, plain: (round: number) => Promise<number[]>): Promise<Round> {
  const rounds: Round[] = []
  for (let r = 0; r < ROUNDS; r += 1) {
    const { value, lagMs } = await withLag(async () => ({ sealed: await sealed(r), plain: await plain(r) }))
    rounds.push({ ...value, lagMs })
    report(`${name}, sealed, round ${r + 1} (loop lag ${lagMs} ms)`, value.sealed)
    report(`${name}, plain, round ${r + 1}`, value.plain)
    if (lagMs <= LAG_VALID_MS) break
  }
  return judged(rounds)
}

describe(`a sealed relay over a far line (${ONE_WAY_MS} ms one way)`, () => {
  it('one request at a time', async () => {
    const one = async (fetchOne: (n: number) => Promise<number>, r: number): Promise<number[]> => {
      const times: number[] = []
      for (let n = 0; n < 6; n += 1) times.push(await fetchOne(r * 1000 + n))
      return times
    }
    const round = await judgedRound('one at a time', (r) => one(sealedSmall, r), (r) => one(plainSmall, r))
    // One relay round trip, as plain: two (the old one-POST-at-a-time carrier) is 2x.
    expect(median(round.sealed)).toBeLessThan(median(round.plain) * SEALED_OVER_PLAIN_MAX)
  }, 120_000)

  it('eight requests at once, as a page opening does', async () => {
    const eight = (fetchOne: (n: number) => Promise<number>, r: number): Promise<number[]> =>
      Promise.all(Array.from({ length: 8 }, (_, n) => fetchOne(r * 1000 + 100 + n)))
    const round = await judgedRound('eight at once', (r) => eight(sealedSmall, r), (r) => eight(plainSmall, r))
    expect(median(round.sealed)).toBeLessThan(median(round.plain) * SEALED_OVER_PLAIN_MAX)
  }, 120_000)

  it('a request a moment after a 1 MB upload started', async () => {
    const rounds: { worst: number; lagMs: number }[] = []
    for (let r = 0; r < ROUNDS; r += 1) {
      const { value: behind, lagMs } = await withLag(async () => {
        const upload = sealedFetch(link.connection, { method: 'POST', path: '/api/upload', body: UPLOAD }).then((answer) => readBody(answer.body))
        await sleep(20)
        const times = await Promise.all([sealedSmall(r * 1000 + 200), sleep(ONE_WAY_MS).then(() => sealedSmall(r * 1000 + 201))])
        await upload
        return times
      })
      report(`behind an upload, sealed, round ${r + 1} (loop lag ${lagMs} ms)`, behind)
      rounds.push({ worst: Math.max(...behind), lagMs })
      if (lagMs <= LAG_VALID_MS) break
    }
    // Not stuck behind the upload's POST: about one round trip, never the upload's whole transfer.
    expect(judged(rounds).worst).toBeLessThan(2 * ONE_WAY_MS * SEALED_OVER_PLAIN_MAX + 100)
  }, 120_000)

  it('requests trickling in, one every 50 ms (taps and scrolls)', async () => {
    // Each lands while the ones before it are on the line: one POST at a time, each waited a round trip for the last.
    const trickle = (fetchOne: (n: number) => Promise<number>, r: number): Promise<number[]> =>
      Promise.all(Array.from({ length: 10 }, (_, n) => sleep(n * 50).then(() => fetchOne(r * 1000 + 300 + n))))
    const round = await judgedRound('trickle', (r) => trickle(sealedSmall, r), (r) => trickle(plainSmall, r))
    expect(median(round.sealed)).toBeLessThan(median(round.plain) * SEALED_OVER_PLAIN_MAX)
  }, 120_000)
})
