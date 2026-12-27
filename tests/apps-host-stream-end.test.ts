import { afterEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import type net from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'
import { createAppsHost, type TableActor } from '../registry/src/apps-host'

/**
 * A TABLE'S EVENT STREAM, ENDED BY THE HOST WHILE ITS READER HAD STALLED.
 *
 * `end()` on an answer whose reader takes nothing does not close it, so the
 * stream's beat came round to it again. This file drives the apps host with
 * no network: a request is built by hand, and its answer goes to a writer of
 * the test's own.
 */

const ORIGIN = 'http://note.localhost'
const ann = (): TableActor => ({ username: 'ann', via: 'bearer' })
const noPage = (): string => ''
const turns = async (count: number): Promise<void> => {
  for (let turn = 0; turn < count; turn++) await new Promise<void>((resolve) => setImmediate(resolve))
}

/** A request and its answer. `stalled`: the reader takes nothing, so what is written stays queued and the answer never closes. */
function asked(method: string, body: unknown, stalled: boolean): { request: http.IncomingMessage; response: http.ServerResponse; said: () => string } {
  const taken: Buffer[] = []
  const socket = stalled
    ? new Writable({ highWaterMark: 1, write: () => undefined })
    : new Writable({ write: (chunk: Buffer, _encoding, done) => (taken.push(Buffer.from(chunk)), done()) })
  const request = new http.IncomingMessage(socket as unknown as net.Socket)
  request.method = method
  // Whole, as a parser would mark it: a message that ends unmarked counts as cut off, and takes its socket with it.
  request.complete = true
  if (body !== undefined) request.push(JSON.stringify(body))
  request.push(null)
  const response = new http.ServerResponse(request)
  response.assignSocket(socket as unknown as net.Socket)
  return { request, response, said: () => Buffer.concat(taken).toString('utf8') }
}

let dir = ''
afterEach(() => {
  vi.useRealTimers()
  if (dir !== '') rmSync(dir, { recursive: true, force: true })
})

describe('a table stream the host ended while its reader had stalled', () => {
  it('is written to no more, and raises no error', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    dir = mkdtempSync(path.join(tmpdir(), 'apps-host-stream-'))
    const host = createAppsHost({ origin: ORIGIN, directory: dir })
    try {
      const made = asked('POST', { app: 'five' }, false)
      expect(host.handle(made.request, made.response, new URL('/api/tables', ORIGIN), ann, noPage)).toBe(true)
      await turns(5)
      const id = (JSON.parse(made.said().split('\r\n\r\n')[1] ?? '{}') as { id?: string }).id ?? ''
      expect(id).toMatch(/^[a-z0-9]{12}$/)

      const watch = asked('GET', undefined, true)
      expect(host.handle(watch.request, watch.response, new URL(`/api/g/${id}/stream`, ORIGIN), ann, noPage)).toBe(true)
      await turns(5)
      expect(watch.response.headersSent).toBe(true)
      // The stream hears its own errors: one nobody hears is an uncaught exception.
      expect(watch.response.listenerCount('error')).toBeGreaterThan(0)
      const errors: unknown[] = []
      watch.response.on('error', (error) => errors.push(error))

      // The account is deleted: its table goes, and the stream is ended. Its reader takes nothing, so it does not close.
      host.forget('ann')
      expect(watch.response.writableEnded).toBe(true)
      const wrote = vi.spyOn(watch.response, 'write')
      vi.advanceTimersByTime(25_000 * 3)
      await turns(5)
      expect(wrote).not.toHaveBeenCalled()
      expect(errors).toEqual([])
    } finally {
      host.stop()
    }
  })
})
