import http from 'node:http'
import type net from 'node:net'
import { createGunzip } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { openStream } from '../src/main/fleet/routes'
import type { FleetService } from '../src/main/fleet/service'
import { STREAM_GZIP_EVENT, STREAM_GZIP_HEADER } from '../src/main/mobile-http'
import { sealProofHeaders } from '../src/main/seal-proof'
import type { FleetEvent } from '../src/shared/fleet'

/** The fleet's stream has a writer of its own (fleet/routes.ts), held to startSse's rule (mobile-http.ts · streamFlush). */
describe('the fleet stream, compressed by who asks for it', () => {
  const cleanup: Array<() => void> = []
  afterEach(() => cleanup.splice(0).forEach((run) => run()))

  const event = { type: 'words', words: 'a name somebody chose, and beside it a line of a terminal: 4f9c1e07a2b85d36c0de' }

  /** The bytes on the line for an event, and for the same event right after it; both are read before a third. */
  const firstAndAgain = async (headers: Record<string, string>): Promise<{ encoding: string | undefined; first: number; again: number }> => {
    let send!: (event: FleetEvent) => void
    const service = { subscribe: (listener: typeof send) => ((send = listener), () => undefined) } as unknown as FleetService
    const server = http.createServer((request, response) => openStream(request, response, service))
    cleanup.push(() => server.close())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = http.get({ host: '127.0.0.1', port: (server.address() as net.AddressInfo).port, path: '/', headers }, resolve)
      request.on('error', reject)
      cleanup.push(() => request.destroy())
      // The head goes out with the first event.
      void expect.poll(() => send !== undefined).toBe(true).then(() => send(event as unknown as FleetEvent))
    })
    const encoding = response.headers['content-encoding']
    let bytes = 0
    let text = ''
    const plain = encoding === 'gzip' ? createGunzip() : null
    plain?.on('data', (part: Buffer) => (text += part.toString()))
    response.on('data', (part: Buffer) => {
      bytes += part.length
      if (plain) plain.write(part)
      else text += part.toString()
    })
    const read = (times: number) => expect.poll(() => text.split(event.words).length - 1).toBe(times)
    await read(1)
    const first = bytes
    send(event as unknown as FleetEvent)
    await read(2)
    return { encoding, first, again: bytes - first }
  }

  it('is plain inside a seal, whoever asks and however', async () => {
    for (const asked of [{}, { 'accept-encoding': 'gzip' }, { [STREAM_GZIP_HEADER]: STREAM_GZIP_EVENT }, { [STREAM_GZIP_HEADER]: '1', 'accept-encoding': 'gzip' }]) {
      const { encoding, first, again } = await firstAndAgain({ ...sealProofHeaders(), ...asked } as Record<string, string>)
      expect(encoding, JSON.stringify(asked)).toBeUndefined()
      expect(again).toBe(first)
    }
  })

  it('keeps its window outside one, for a reader that offers gzip', async () => {
    const { encoding, first, again } = await firstAndAgain({ 'accept-encoding': 'gzip' })
    expect(encoding).toBe('gzip')
    expect(again).toBeLessThan(first / 3)
  })

  it('is plain outside one for a reader that does not: a header turns nothing on', async () => {
    for (const word of [STREAM_GZIP_EVENT, '1']) expect((await firstAndAgain({ [STREAM_GZIP_HEADER]: word })).encoding).toBeUndefined()
  })
})
