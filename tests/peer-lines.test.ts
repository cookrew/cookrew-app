// THE DAEMON'S END OF THE DIRECT LINES BETWEEN TWO COMPUTERS (peer-lines.ts), against an app that says
// whatever it likes. The whole road, with the app's real end and a real WebRTC link, is
// native/core/console/peer_lines_test.go.
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deviceIdFor, mintDeviceKey, signWithDevice, type AccountFile } from '../src/main/account-v2'
import { createPeerLines, type LinePort, type PeerLinesDeps, REST_MS } from '../src/main/peer-lines'
import type { PeerRoad } from '../src/main/seal-peers'
import { makeRtcBind } from '../src/shared/rtc-bind'

const computer = () => {
  const keys = mintDeviceKey()
  const deviceId = deviceIdFor(keys.publicKeyJwk)
  const held = { ...keys, deviceId } as unknown as AccountFile
  return { deviceId, signer: { jwk: held.publicKeyJwk, sign: (message: string) => signWithDevice(held, message) } }
}
const THEM = computer()
const sdp = (digit: string): string => `v=0\r\na=fingerprint:sha-256 ${Array.from({ length: 32 }, () => `${digit}${digit}`).join(':')}\r\n`
const OFFER = JSON.stringify({ sdp: sdp('A') })
const answerBy = (who: ReturnType<typeof computer>, offer = sdp('A')): string =>
  JSON.stringify({ sdp: sdp('B'), bind: makeRtcBind({ device: who.deviceId, offerSdp: offer, answerSdp: sdp('B'), signer: who.signer }) })

type Said = Record<string, unknown>

function app() {
  const events = new EventEmitter()
  const heard: Said[] = []
  const state = { closed: 0 }
  const port: LinePort = { postMessage: (message) => void heard.push(message as Said), on: (event: string, listener: (event: { data: unknown }) => void) => events.on(event, listener), start: () => undefined, close: () => void (state.closed += 1) }
  return { port, heard, state, says: (data: Said) => events.emit('message', { data }), goes: () => events.emit('close'), last: (t: string) => heard.filter((m) => m.t === t).at(-1) }
}

function daemon(answer: () => string = () => answerBy(THEM), over: Partial<PeerLinesDeps> = {}) {
  const asked: Array<[string, string]> = []
  const roads: PeerRoad[] = []
  const lines = createPeerLines({
    ask: async (_machine, route, body) => (asked.push([route, body]), { status: 200, body: answer() }),
    road: async (_machine, road) => (roads.push(road), true),
    may: () => true,
    isPublic: () => false,
    ...over
  })
  let end: () => void = () => undefined
  const open = (): void => lines.opened(THEM.deviceId, new Promise((resolve) => (end = resolve)))
  return { lines, asked, roads, open, end: () => end() }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))

/** A session in use, its knock answered by `answer`, and the app's word that a line opened. */
async function knocked(answer?: () => string) {
  const [it, there] = [daemon(answer), app()]
  it.lines.serve(there.port)
  it.open()
  it.lines.use(THEM.deviceId)
  const id = there.last('session')?.id as number
  there.says({ t: 'knock', id, ask: 1, kind: 'offer', body: OFFER })
  await settle()
  there.says({ t: 'took', id, line: 7 })
  await settle()
  return { ...it, there, id }
}

afterEach(() => void vi.useRealTimers())

describe('whose line it is', () => {
  it('takes a line whose answer that computer signed for this very offer', async () => {
    const { roads, there, asked } = await knocked()
    expect(asked).toEqual([['api/rtc/offer', OFFER]])
    expect(there.last('knocked')).toMatchObject({ ask: 1, status: 200, body: answerBy(THEM) })
    expect(roads).toHaveLength(1)
    expect(there.last('drop')).toBeUndefined()
  })

  it.each<[string, () => string]>([
    ['signed by another computer', () => answerBy(computer())],
    ['signed for another offer', () => answerBy(THEM, sdp('C'))],
    ['not signed at all', () => JSON.stringify({ sdp: sdp('B') })],
    ['not an answer', () => 'no']
  ])('drops a line whose answer was %s', async (_what, answer) => {
    const { roads, there, id } = await knocked(answer)
    expect(roads).toHaveLength(0)
    expect(there.last('drop')).toEqual({ t: 'drop', id, line: 7 })
  })

  it('drops a line nobody knocked for, and asks nothing but the two things an app may ask', async () => {
    const [{ lines, open, roads, asked }, there] = [daemon(), app()]
    lines.serve(there.port)
    open()
    lines.use(THEM.deviceId)
    const id = there.last('session')?.id as number
    there.says({ t: 'took', id, line: 1 })
    there.says({ t: 'knock', id, ask: 2, kind: '../terminal', body: '{}' })
    there.says({ t: 'knock', id: 999, ask: 3, kind: 'offer', body: OFFER })
    await settle()
    expect(roads).toHaveLength(0)
    expect(asked).toEqual([])
    expect(there.heard.filter((m) => m.t === 'knocked').sort((a, b) => Number(a.ask) - Number(b.ask))).toMatchObject([{ ask: 2, status: 0 }, { ask: 3, status: 0 }])
  })
})

describe('when a line is held', () => {
  it('says a session once it is used, that it rests two minutes after the last use, and its end', async () => {
    vi.useFakeTimers()
    const [{ lines, open, end }, there] = [daemon(), app()]
    lines.serve(there.port)
    open()
    expect(there.heard).toEqual([])
    const [one, two] = [lines.use(THEM.deviceId.toUpperCase()), lines.use(THEM.deviceId)]
    expect(there.heard).toMatchObject([{ t: 'session', machine: THEM.deviceId, public: false }])
    one()
    one() // said twice is once
    vi.advanceTimersByTime(REST_MS * 2)
    expect(there.last('used')).toBeUndefined()
    two()
    vi.advanceTimersByTime(REST_MS - 1)
    const again = lines.use(THEM.deviceId)
    vi.advanceTimersByTime(REST_MS * 2)
    expect(there.last('used')).toBeUndefined()
    again()
    vi.advanceTimersByTime(REST_MS)
    expect(there.last('used')).toMatchObject({ used: false })
    lines.use(THEM.deviceId)
    expect(there.last('used')).toMatchObject({ used: true })
    end()
    await vi.advanceTimersByTimeAsync(0)
    expect(there.last('over')).toBeDefined()
  })

  it('says nothing of a computer that gets no line, and says a used session to an app that came later', () => {
    const [no, there] = [daemon(undefined, { may: () => false }), app()]
    no.lines.serve(there.port)
    no.open()
    no.lines.use(THEM.deviceId)
    expect(there.heard).toEqual([])
    const [yes, late] = [daemon(), app()]
    yes.open()
    yes.lines.use(THEM.deviceId)
    yes.lines.serve(late.port)
    expect(late.heard).toMatchObject([{ t: 'session' }])
  })
})

describe('what a line carries', () => {
  it('a request and its answer in pieces; stopped by its asker; failed with the line', async () => {
    const { roads, there, id } = await knocked()
    const [road] = roads
    const up = road.fetch('/~seal/up?s=1', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array([1, 2]) })
    const asked = there.last('open') as Said
    expect(asked).toMatchObject({ id, line: 7, method: 'POST', path: '/~seal/up?s=1', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array([1, 2]) })
    there.says({ t: 'head', id, req: asked.req, status: 204 })
    there.says({ t: 'end', id, req: asked.req })
    expect((await up).status).toBe(204)

    const stop = new AbortController()
    const down = road.fetch('/~seal/down?s=1', { signal: stop.signal })
    const { req } = there.last('open') as Said
    there.says({ t: 'head', id, req, status: 200 })
    there.says({ t: 'chunk', id, req, data: new Uint8Array([5]) })
    const reader = ((await down).body as ReadableStream<Uint8Array>).getReader()
    expect((await reader.read()).value).toEqual(new Uint8Array([5]))
    stop.abort()
    await expect(reader.read()).rejects.toBeDefined()
    expect(there.last('cancel')).toMatchObject({ req })

    const hung = road.fetch('/~seal/up', { method: 'POST' })
    there.says({ t: 'left', id, line: 7 })
    await road.ended
    await expect(hung).rejects.toThrow('gone')
    await expect(road.fetch('/~seal/up', { method: 'POST' })).rejects.toThrow('gone')
  })

  it('ends with the app\'s port, and a line let go of here is dropped there', async () => {
    const one = await knocked()
    one.there.goes()
    await one.roads[0].ended
    const two = await knocked()
    two.roads[0].close()
    expect(two.there.last('drop')).toMatchObject({ line: 7 })
    const next = app()
    two.lines.serve(next.port)
    expect(two.there.state.closed).toBe(1)
    expect(next.heard).toMatchObject([{ t: 'session', id: two.id }])
  })
})
