// A SEALED GET WHOSE LOOPBACK ANSWER HANGS UP IS ONE STREAM FAILING, NOT THE SESSION (2026-12-06).
//
// The installed 0.7.13 daemon logged `seal2: GET /api/… failed: socket hang up` several times while the phone's
// live view kept working over the relay. It is the Mac's own loopback dial to its companion failing for ONE
// stream; the sealed session is carried by the down long-poll and is untouched. These tests pin both halves of
// that reading: a hang-up on one stream leaves the session sealed and the next request answered, and a hang-up
// that is only the echo of the CALLER aborting is not reported as the companion failing at all.
import { afterEach, describe, expect, it } from 'vitest'
import type { BridgeCall, BridgeDialer, BridgeResponse } from '../src/main/canvas-bridge'
import { serveHttpStream } from '../src/main/seal2-serve-http'
import { readBody, requestFields, sealedFetch } from '../src/shared/seal2/http'
import { runSeal2Link, type Seal2Link } from '../src/shared/seal2/http-link'
import { ABORT } from '../src/shared/seal2/spec'
import { farLine } from './support/seal2-slow-line'

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

let link: Seal2Link | null = null
let farEnd: { close(): void } | null = null
afterEach(() => {
  link?.close()
  link = null
  farEnd?.close()
  farEnd = null
})

/** No answer ever comes from loopback; the dial's error is the one serveHttpStream reports for its stream. */
const noAnswer: BridgeDialer = (_input, _onResponse: (response: BridgeResponse) => void, onError) => {
  const call: BridgeCall = {
    write: () => undefined,
    end: () => undefined,
    destroy: () => undefined
  }
  setTimeout(() => onError(new Error('socket hang up')), 0)
  return call
}

describe('a sealed GET whose loopback answer hangs up', () => {
  it('is one stream failing, not the session: it stays sealed and the next request on it is answered', async () => {
    const logs: string[] = []
    const far = await farLine({
      oneWayMs: 5,
      onStream: (stream) => {
        if (stream.fields[':path'] === '/api/hangup') {
          serveHttpStream(stream, { dial: noAnswer, headersFor: (asked) => asked, log: (line) => logs.push(line) })
          return
        }
        stream.respond(200, { 'content-type': 'text/plain' })
        void stream.writable.getWriter().close().catch(() => undefined)
      }
    })
    farEnd = far
    link = runSeal2Link({ url: (path) => `https://relay.test${path}`, fetchFn: far.fetchFn, retryMs: 20 }, far.session)
    await expect(sealedFetch(link.connection, { method: 'GET', path: '/api/hangup' })).rejects.toMatchObject({ code: ABORT.upstream })
    expect(logs).toContain('seal2: GET /api/hangup failed: socket hang up')
    expect(link.connection.closed).toBe(false)
    const answer = await sealedFetch(link.connection, { method: 'GET', path: '/api/after' })
    expect(answer.status).toBe(200)
    expect((await readBody(answer.body)).length).toBe(0)
    expect(link.connection.closed).toBe(false)
  })
})

describe('a hang-up that is only the echo of the caller aborting', () => {
  it('is not reported as the companion failing: the stream was already over', async () => {
    const logs: string[] = []
    let served!: () => void
    const onServed = new Promise<void>((resolve) => (served = resolve))
    const far = await farLine({
      oneWayMs: 5,
      onStream: (stream) => {
        if (stream.fields[':path'] !== '/api/caller-drops') {
          stream.respond(200, {})
          void stream.writable.getWriter().close().catch(() => undefined)
          return
        }
        served()
        // The dial never answers; when the caller's abort reaches this end, serveHttpStream destroys the call,
        // and the loopback reports the destroy as a socket hang-up of its own.
        const dial: BridgeDialer = (_input, _onResponse, onError) => ({
          write: () => undefined,
          end: () => undefined,
          destroy: () => setTimeout(() => onError(new Error('socket hang up')), 0)
        })
        serveHttpStream(stream, { dial, headersFor: (asked) => asked, log: (line) => logs.push(line) })
      }
    })
    farEnd = far
    link = runSeal2Link({ url: (path) => `https://relay.test${path}`, fetchFn: far.fetchFn, retryMs: 20 }, far.session)
    const stream = link.connection.openStream('http', requestFields('GET', '/api/caller-drops'))
    await onServed
    stream.abort(ABORT.cancel, 'the caller stopped')
    await settle(60)
    expect(logs).toEqual([])
    expect(link.connection.closed).toBe(false)
  })
})
