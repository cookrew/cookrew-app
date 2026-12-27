import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createMachineGuestDoor } from '../src/main/machine-guest'
import { createMachineRoad } from '../src/main/machine-road'
import { refusedSession } from '../src/main/relay-refusal'
import { createRemoteRevalidation } from '../src/main/remote-revalidate'
import { readFleetAnswer, type RemoteRead } from '../src/main/zoom-fleet'
import type { SealedResponse } from '../src/shared/seal2/http'
import { longAnswer } from './support/long-answer'

const machine = '00000000-0000-4000-8000-000000000001'
const json = new TextEncoder()
const MiB = 1024 * 1024

function peerWith(bytes: Uint8Array, headers: Record<string, string> = {}, status = 200) {
  const body = new Response(new Uint8Array(bytes)).body!
  const road = createMachineRoad({ sealed: async () => ({ status, headers, body } as SealedResponse) })
  return async (route: RemoteRead): Promise<Response> => {
    const sent = await road.relayed(machine, route)
    if (!sent.ok) throw Error('the test peer did not answer')
    return sent.response
  }
}

// Oversized but valid JSON, with and without transport compression. It arrives at the same
// boundary as a real peer's body; no installed process, authorization or network is involved.
describe('the daemon’s own reads of another machine', () => {
  it.each(['plain', 'gzip'] as const)('rejects an oversized fleet read (%s)', async (encoding) => {
    const bytes = json.encode(JSON.stringify({ rows: 'a'.repeat(2 * MiB + 1) }))
    const answer = encoding === 'plain' ? peerWith(bytes) : peerWith(gzipSync(bytes), { 'content-encoding': 'gzip' })
    expect(await readFleetAnswer('api/fleet', await answer('api/fleet'))).toBeNull()
  })

  it('selects the ceiling from the requested route, not from the reply', async () => {
    const value = { rows: 'a'.repeat(130 * 1024) }
    const bytes = json.encode(JSON.stringify(value))
    const headers = { 'content-type': 'text/event-stream', 'content-length': '1' }
    expect(await readFleetAnswer('api/fleet', await peerWith(bytes, headers)('api/fleet'))).toEqual(value)
    expect(await readFleetAnswer('api/fleet/gauges', await peerWith(bytes, headers)('api/fleet/gauges'))).toBeNull()
  })

  it('stops taking bytes as soon as the bound is crossed', async () => {
    let reads = 0
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (reads === 256) return controller.close()
        reads += 1
        controller.enqueue(new Uint8Array(16 * 1024))
      },
      cancel() { cancelled = true }
    }, { highWaterMark: 0 })
    expect(await readFleetAnswer('api/fleet', new Response(body))).toBeNull()
    expect(reads).toBe(129)
    expect(cancelled).toBe(true)
  })

  it('does not cache an oversized answer or treat it as sign-out', async () => {
    const held = createRemoteRevalidation()
    const route = 'api/fleet/gauges'
    const read = (response: Response) => readFleetAnswer(route, response)
    const oversize = json.encode(JSON.stringify({ rows: 'a'.repeat(130 * 1024) }))
    const tooLong = await held.get(machine, route, () => peerWith(oversize, { etag: '"large"' })(route), read)
    expect(tooLong.value).toBeNull()
    expect(tooLong.response?.status).toBe(200)
    expect(held.size()).toBe(0)
    const next = await held.get(machine, route, (headers) => {
      expect(headers).toEqual({})
      return peerWith(json.encode('{"cpu":1}'), { etag: '"small"' })(route)
    }, read)
    expect(next.value).toEqual({ cpu: 1 })
    expect(held.size()).toBe(1)
  })

  it('reads a long 401 no further than a sentence, and the page still gets all of it', async () => {
    const bytes = json.encode(JSON.stringify({ error: 'a'.repeat(2 * MiB) }))
    const refused: string[] = []
    const guest = createMachineGuestDoor({
      relayed: async (_id, route) => ({ ok: true, response: await peerWith(gzipSync(bytes), { 'content-encoding': 'gzip' }, 401)(route as RemoteRead) }),
      keyOf: () => 'key', asset: async () => null, locked: () => false, refused: (id) => void refused.push(id)
    })
    const parsed: number[] = []
    const parse = JSON.parse
    JSON.parse = ((text: string) => (parsed.push(text.length), parse(text))) as typeof JSON.parse
    try {
      const answer = await guest.handle(new Request(`cookrew-machine://${machine}/api/m/${machine}/api/fleet`))
      expect([answer.status, (await answer.arrayBuffer()).byteLength]).toEqual([401, bytes.byteLength])
    } finally {
      JSON.parse = parse
    }
    expect(refused).toEqual([machine])
    expect(Math.max(0, ...parsed)).toBeLessThan(64 * 1024)
  })

  it('tells the relay’s word on the session from a machine’s own 401, by no more than a sentence', async () => {
    const said = (error: string, status = 401) => refusedSession(new Response(JSON.stringify({ error }), { status }))
    expect([await said('unauthenticated'), await said('Unauthorized'), await said('unauthenticated', 403)]).toEqual([true, false, false])
    const { response, seen } = longAnswer(MiB, 401, '{"error":"unauthenticated"}')
    expect(await refusedSession(response)).toBe(false)
    expect(seen.taken).toBeLessThan(128 * 1024)
  })

  it('reads a refused handshake that way, where the sessions to other machines are made', () => {
    // index.ts cannot be imported: its text is what can be held.
    const index = readFileSync('src/main/index.ts', 'utf8')
    const peers = index.slice(index.indexOf('const sealPeers = createSealPeers('), index.indexOf('const peerLines = createPeerLines('))
    expect(peers).toContain('refusedSession(sent.response)')
    expect(peers).not.toMatch(/\.(json|text|arrayBuffer)\(\)/)
  })

  it('leaves the road’s larger page reads unchanged', async () => {
    const bytes = json.encode(JSON.stringify({ rows: 'a'.repeat(2 * MiB + 1) }))
    const answer = await peerWith(gzipSync(bytes), { 'content-encoding': 'gzip' })('api/fleet')
    expect((await answer.arrayBuffer()).byteLength).toBe(bytes.byteLength)
  })
})
