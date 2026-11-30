// THE PHONE'S SERVER HANDS …/replica/res TO THE REPLICA, BELOW ITS OWN GATE (mobile-server.ts · replicaResource).
import type http from 'node:http'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { handle, type MobileServerDeps } from '../src/main/mobile-server'
import { replicaResourcePath } from '../src/shared/replica-resources'

const ROOT = 'the-root-pairing-token-abcdefgh'

function exchange(url: string, headers: Record<string, string>) {
  const made = new EventEmitter() as http.IncomingMessage
  made.method = 'GET'
  made.url = url
  made.headers = { host: '127.0.0.1:8643', ...headers }
  Object.assign(made, { socket: { remoteAddress: '192.168.2.77' } })
  const captured = { status: 0, body: '' }
  const response = {
    setHeader: () => undefined,
    getHeader: () => undefined,
    writeHead(status: number) {
      captured.status = status
      return response
    },
    end(chunk?: string | Buffer) {
      if (chunk) captured.body += chunk.toString()
    },
    on: () => response,
    once: () => response
  } as unknown as http.ServerResponse
  return { made, response, captured }
}

function deps(replicaResource: MobileServerDeps['replicaResource']): MobileServerDeps {
  return {
    multiInstance: () => false,
    store: { focusedId: 'w1', workspaceState: () => ({ nodes: [], edges: [] }), bySlug: () => undefined },
    traces: { latestCheckpoint: () => null },
    interactiveBrowserEnabled: () => false,
    pairingToken: ROOT,
    perDeviceOnly: () => false,
    rendererDir: '/nonexistent',
    replicaResource
  } as unknown as MobileServerDeps
}

describe('a replica resource through the phone’s server', () => {
  it('a paired ask reaches the replica’s own handler, which answers it', async () => {
    const replicaResource = vi.fn(async (_request: http.IncomingMessage, response: http.ServerResponse) => {
      response.writeHead(200).end('bytes')
      return true
    })
    const { made, response, captured } = exchange(replicaResourcePath('card-1', 1, 'deadbeef'), { authorization: `Bearer ${ROOT}` })
    await handle(made, response, deps(replicaResource))
    expect(replicaResource).toHaveBeenCalledTimes(1)
    expect(captured).toEqual({ status: 200, body: 'bytes' })
  })

  it('an ask with no credential is refused by the server’s gate before the replica is asked', async () => {
    const replicaResource = vi.fn(async () => true)
    const { made, response, captured } = exchange(replicaResourcePath('card-1', 1, 'deadbeef'), {})
    await handle(made, response, deps(replicaResource))
    expect(captured.status).toBe(401)
    expect(replicaResource).not.toHaveBeenCalled()
  })
})
