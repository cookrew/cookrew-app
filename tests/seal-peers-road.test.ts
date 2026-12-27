// A SESSION BETWEEN TWO COMPUTERS CHANGES ITS ROAD (seal-peers.ts · PeerRoad): opened through the
// real relay, moved onto a line straight to the other computer and back, with nothing asked twice
// or lost. The road here reaches that computer's own door, as the direct link's bridge does.
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { RELAY_MARKER } from '../src/main/canvas-bridge'
import { createSealPeers, type PeerRoad } from '../src/main/seal-peers'
import { readBody } from '../src/shared/seal2/http'
import { isSealPath, loopbackDialer, routeSeal, startRelayWorld, until, verifyDevice } from './support/seal2-relay-world'

const BIG = randomBytes(700_000)
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run()
})

async function twoComputers() {
  const asked = new Map<string, number>()
  let ticks = 0
  const world = await startRelayWorld(
    (terminus) =>
      createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://mac.test')
        if (isSealPath(url.pathname)) return void routeSeal(request, response, terminus())
        asked.set(url.pathname, (asked.get(url.pathname) ?? 0) + 1)
        if (url.pathname === '/api/ticks') {
          response.writeHead(200, { 'content-type': 'text/event-stream' })
          const timer = setInterval(() => response.write(`${(ticks += 1)}\n`), 10)
          return void response.on('close', () => clearInterval(timer))
        }
        const parts: Buffer[] = []
        request.on('data', (part: Buffer) => parts.push(part))
        request.on('end', () => response.end(url.pathname === '/api/big' ? BIG : hash(Buffer.concat(parts))))
      }),
    (port, mac, other) => ({
      codeFor: () => null,
      dial: loopbackDialer(port),
      device: { self: () => mac.signer, verify: verifyDevice, trusted: async (id) => id === other.id, admits: (id) => id === other.id },
      deviceHttp: () => true
    })
  )
  cleanup.push(() => world.close())
  const relay = world.capture(world.otherDesktop.session)
  const relayed: string[] = []
  const peers = createSealPeers({
    self: () => world.otherDesktop.signer,
    verify: verifyDevice,
    relayed: (_id, route, init) => (relayed.push(route.split('?')[0]), relay(`${world.prefix()}${route}`, init)),
    // Far longer than a test waits: what moves at once does not sleep out a retry.
    retryMs: 4_000
  })
  cleanup.push(() => peers.close())
  const road = () => {
    let end: () => void = () => undefined
    const state = { carried: [] as string[], closed: 0, broken: false, breakDown: (): void => undefined }
    const made: PeerRoad = {
      fetch: async (path, init) => {
        if (state.broken) throw new Error('the line is gone')
        state.carried.push(path.split('?')[0])
        const answer = await fetch(`${world.mac.origin}${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), [RELAY_MARKER]: '1' } })
        if (!path.startsWith('/~seal/down')) return answer
        const reader = (answer.body as ReadableStream<Uint8Array>).getReader()
        const body = new ReadableStream<Uint8Array>({
          start: (controller) => void (state.breakDown = () => controller.error(new Error('the line is gone'))),
          pull: async (controller) => {
            const { done, value } = await reader.read()
            if (!done) controller.enqueue(value)
          },
          cancel: () => reader.cancel()
        })
        return new Response(body, { status: answer.status })
      },
      ended: new Promise<void>((resolve) => (end = resolve)),
      close: () => void (state.closed += 1)
    }
    return { made, state, end: () => end() }
  }
  const mac = world.macDevice.id
  const ask = async (body: string): Promise<void> => {
    const answer = await peers.fetch(mac, { method: 'POST', path: '/api/hash', body })
    expect(Buffer.from(await readBody(answer.body)).toString()).toBe(hash(Buffer.from(body)))
  }
  return { peers, mac, ask, asked, relayed, road }
}

describe('a session between two computers', () => {
  it('moves onto a road and back to the relay, with a stream running on and nothing asked twice', async () => {
    const { peers, mac, ask, asked, relayed, road } = await twoComputers()
    await ask('first')
    const stream = (await peers.fetch(mac, { method: 'GET', path: '/api/ticks' })).body.getReader()
    let heard = ''
    void (async () => {
      for (let read = await stream.read(); !read.done; read = await stream.read()) heard += Buffer.from(read.value).toString()
    })().catch(() => undefined)
    const lines = (): number[] => heard.split('\n').slice(0, -1).map(Number)
    await until(() => lines().length > 5, 'the stream')

    const direct = road()
    expect(await peers.road(mac, direct.made)).toBe(true)
    await until(() => direct.state.carried.includes('/~seal/down'), 'the long read on the road')
    const before = lines().length
    await until(() => lines().length > before + 5, 'the stream on the road')
    const onRelay = relayed.length
    await Promise.all(Array.from({ length: 20 }, (_, n) => ask(`on the road ${n}`)))
    const big = await peers.fetch(mac, { method: 'GET', path: '/api/big' })
    expect(hash(await readBody(big.body))).toBe(hash(BIG))
    // Not one of the session's requests crossed the relay meanwhile.
    expect(relayed.length).toBe(onRelay)

    direct.end()
    await until(() => relayed.slice(onRelay).includes('/~seal/down'), 'the long read on the relay again')
    const carried = direct.state.carried.length
    await ask('back')
    expect(direct.state.carried.length).toBe(carried)
    expect(direct.state.closed).toBe(1)
    const after = lines().length
    await until(() => lines().length > after + 5, 'the stream on the relay')
    // Every tick once and in order, across both moves; and the far end was asked for each thing once.
    expect(lines()).toEqual(lines().map((_, n) => n + 1))
    expect(asked.get('/api/ticks')).toBe(1)
    expect(asked.get('/api/hash')).toBe(22)
    // One session all along: hello and finish crossed the relay once and the road never.
    expect(relayed.filter((route) => route === '/~seal/hello')).toHaveLength(1)
    expect(direct.state.carried.some((route) => route === '/~seal/hello' || route === '/~seal/finish')).toBe(false)
    await stream.cancel()
  }, 20_000)

  it('a road that fails a request is let go, and that request goes through the relay', async () => {
    const { peers, mac, ask, relayed, road } = await twoComputers()
    await ask('first')
    const direct = road()
    await peers.road(mac, direct.made)
    await until(() => direct.state.carried.includes('/~seal/down'), 'the long read on the road')
    direct.state.broken = true
    const from = relayed.length
    await ask('after it broke')
    expect(direct.state.closed).toBe(1)
    expect(relayed.slice(from)).toEqual(expect.arrayContaining(['/~seal/up', '/~seal/down']))
  }, 20_000)

  it('a road whose long read breaks off, and says so only later, costs no wait', async () => {
    const { peers, mac, ask, relayed, road } = await twoComputers()
    await ask('first')
    const direct = road()
    await peers.road(mac, direct.made)
    await until(() => direct.state.carried.includes('/~seal/down'), 'the long read on the road')
    await ask('on the road')
    const from = relayed.length
    const began = Date.now()
    direct.state.broken = true
    direct.state.breakDown()
    await until(() => relayed.slice(from).includes('/~seal/down'), 'the long read on the relay', 1_000)
    await ask('after it broke')
    // A retry's wait is 4 s here.
    expect(Date.now() - began).toBeLessThan(2_000)
    const asks = relayed.filter((route) => route === '/~seal/down').length
    direct.end()
    await ask('after it said so')
    // Its end, said late, moves nothing any more.
    expect(relayed.filter((route) => route === '/~seal/down').length).toBe(asks)
  }, 20_000)

  it('takes no road with no session, closes the one it is on when another comes, and when it ends', async () => {
    const { peers, mac, ask, road } = await twoComputers()
    const early = road()
    expect(await peers.road(mac, early.made)).toBe(false)
    expect(early.state).toMatchObject({ closed: 1, carried: [] })
    await ask('first')
    const [one, two] = [road(), road()]
    await peers.road(mac, one.made)
    await peers.road(mac, two.made)
    expect(one.state.closed).toBe(1)
    // The first one's end says nothing of the second.
    one.end()
    await ask('on the second')
    expect(two.state.closed).toBe(0)
    peers.closePeer(mac)
    await until(() => two.state.closed === 1, 'the road let go with its session', 8_000)
  }, 20_000)
})
