import http from 'node:http'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { sealProofHeaders } from '../src/main/seal-proof'
import { afterEach, describe, expect, it } from 'vitest'
import { fleetParts, PARTS_LEAST_CHARS } from '../src/main/fleet/parts'
import { openStream } from '../src/main/fleet/routes'
import type { FleetService } from '../src/main/fleet/service'
import type { FleetEvent, FleetSnapshot } from '../src/shared/fleet'

// The Go app puts the same two events together (native/app/fleet_parts_test.go).
const fixture = JSON.parse(readFileSync(path.join(__dirname, 'fixtures/fleet-parts.json'), 'utf8')) as {
  whole: FleetSnapshot
  first: FleetSnapshot
  rest: unknown
}

const servers: http.Server[] = []
afterEach(() => servers.splice(0).forEach((server) => (server.closeAllConnections(), server.close())))

/** The first `count` events of a stream opened with this query on a service that holds `snapshot`. */
async function openedFrames(
  snapshot: FleetSnapshot, query: string, count: number, shape?: (event: FleetEvent) => FleetEvent | null,
  headers?: Record<string, string>, laterSnapshot = false
): Promise<string[]> {
  const service = {
    subscribe: (send: (event: FleetEvent) => void) => {
      send({ type: 'snapshot', snapshot })
      if (laterSnapshot) send({ type: 'snapshot', snapshot: { ...snapshot, rev: snapshot.rev + 1 } })
      else send({ type: 'focus', rev: snapshot.rev + 1, workspaceId: null })
      return () => undefined
    }
  } as unknown as FleetService
  const server = http.createServer((request, response) =>
    openStream(request, response, service, 60_000, shape, new URL(request.url ?? '/', 'http://machine').searchParams))
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as { port: number }
  const answer = await fetch(`http://127.0.0.1:${port}/api/fleet/stream${query}`, { headers })
  const reader = answer.body!.pipeThrough(new TextDecoderStream()).getReader()
  let text = ''
  try {
    while (text.split('\n\n').length <= count) {
      const next = await reader.read()
      if (next.done) throw new Error('fleet ended before the expected frames')
      text += next.value
    }
    return text.split('\n\n').slice(0, count)
  } finally {
    await reader.cancel()
  }
}

async function opened(snapshot: FleetSnapshot, query: string, count: number, shape?: (event: FleetEvent) => FleetEvent | null): Promise<any[]> {
  return (await openedFrames(snapshot, query, count, shape)).map((frame) => JSON.parse(frame.slice('data: '.length)))
}

/** `whole` with artifacts enough on a resting agent that two parts are worth it. */
function large(): FleetSnapshot {
  const resting = fixture.whole.workspaces[0].agents[1]
  const sheet = { id: 's', kind: 'note' as const, title: 'x'.repeat(200), shared: false }
  const agents = fixture.whole.workspaces[0].agents.map((agent) => (agent === resting ? { ...agent, attachments: Array.from({ length: 200 }, () => sheet) } : agent))
  return { ...fixture.whole, workspaces: [{ ...fixture.whole.workspaces[0], agents }, ...fixture.whole.workspaces.slice(1)] }
}

describe('a fleet in two parts', () => {
  it('has every agent in the first, in order, and cuts only those at rest whose reply was read', () => {
    const parts = fleetParts(large())!
    const cut = (snapshot: FleetSnapshot) => snapshot.workspaces.map((ws) => ws.agents.map((agent) => agent.id))
    expect(cut(parts.first)).toEqual(cut(fixture.whole))
    const small = { ...parts, first: { ...parts.first }, rest: JSON.parse(JSON.stringify(parts.rest)) }
    small.rest.workspaces[0].agents[1].attachments = fixture.whole.workspaces[0].agents[1].attachments
    expect(small).toEqual({ first: fixture.first, rest: fixture.rest })
  })

  it('goes whole when little would be left out', () => {
    expect(JSON.stringify(fixture.whole).length).toBeLessThan(PARTS_LEAST_CHARS)
    expect(fleetParts(fixture.whole)).toBeNull()
  })
})

describe('GET /api/fleet/stream?parts=1', () => {
  it('sends the first part without a mark, the rest with it, then the changes', async () => {
    const snapshot = large()
    const [first, rest, change] = await opened(snapshot, '?fleet=1&parts=1&have=', 3)
    expect(first).toEqual({ type: 'snapshot', more: true, snapshot: JSON.parse(JSON.stringify(fleetParts(snapshot)!.first)) })
    const [whole] = await opened(snapshot, '?fleet=1&have=', 1)
    expect(rest).toEqual({ type: 'rest', rev: snapshot.rev, mark: whole.mark, tag: whole.tag, ...JSON.parse(JSON.stringify(fleetParts(snapshot)!.rest)) })
    expect(change.type).toBe('focus')
  })

  it('sends the whole fleet to an app that does not ask, a room\'s member, and a small machine; and resumes as before', async () => {
    const snapshot = large()
    for (const [held, query, shape] of [
      [snapshot, ''], [snapshot, '?fleet=1&have='], [snapshot, '?parts=1'], [fixture.whole, '?fleet=1&parts=1&have='],
      [snapshot, '?fleet=1&parts=1', (event: FleetEvent) => event]
    ] as const) {
      const [event, next] = await opened(held, query, 2, shape)
      expect(event.snapshot).toEqual(JSON.parse(JSON.stringify(held)))
      expect([event.more, next.type]).toEqual([undefined, 'focus'])
    }
    const [, rest] = await opened(snapshot, '?fleet=1&parts=1&have=', 2)
    for (const have of [rest.mark, rest.tag]) {
      expect((await opened(snapshot, `?fleet=1&parts=1&have=${have}`, 1))[0]).toMatchObject({ type: 'resume', have })
    }
  })
})


describe('a padded fleet opening', () => {
  const snapshot = { ...large(), machine: { ...fixture.whole.machine, name: 'fixture'.repeat(3000) } }
  const query = '?fleet=1&parts=1&have='
  const asked = `${query}&opening=gzip`
  const sealed = sealProofHeaders()

  it('packs the opening parts independently and leaves the next snapshot byte for byte plain', async () => {
    const plain = await openedFrames(snapshot, query, 3, undefined, sealed, true)
    const packed = await openedFrames(snapshot, asked, 3, undefined, sealed, true)
    for (const [i, kind] of ['snapshot', 'rest'].entries()) {
      const [event, data] = packed[i].split('\n')
      expect(event).toBe(`event: ${kind}-gzip`)
      const member = Buffer.from(JSON.parse(data.slice(6)), 'base64')
      expect(member[3] & 4).toBe(4)
      expect(gunzipSync(member).toString()).toBe(plain[i].slice(6))
    }
    expect(packed[2]).toBe(plain[2])
  })

  it('requires both the query and the proof, and keeps reshaped member frames unchanged', async () => {
    const plain = await openedFrames(snapshot, query, 2)
    expect(await openedFrames(snapshot, asked, 2)).toEqual(plain)
    expect(await openedFrames(snapshot, query, 2, undefined, { ...sealed, 'x-cookrew-stream-gzip': 'event' })).toEqual(plain)
    const shape = (event: FleetEvent) => event
    expect(await openedFrames(snapshot, asked, 2, shape, sealed)).toEqual(await openedFrames(snapshot, query, 2, shape, sealed))
    const tag = JSON.parse(plain[1].slice(6)).tag
    const [resume] = await openedFrames(snapshot, `?fleet=1&parts=1&have=${tag}&opening=gzip`, 1, undefined, sealed)
    expect(JSON.parse(resume.slice(6)).type).toBe('resume')
  })
})
