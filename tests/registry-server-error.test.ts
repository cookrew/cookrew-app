import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'

/**
 * THE REGISTRY'S SERVER HEARS ITS OWN ERRORS. Listening, an error is one
 * connection it could not take; an 'error' no listener hears is thrown, and
 * that ended the process with every door's line.
 */

const failed = (code: string): Error => Object.assign(new Error(`accept ${code}`), { code })

let dir = ''
let server: Server | null = null
afterEach(async () => {
  const open = server
  server = null
  if (open?.listening) {
    open.closeAllConnections()
    await new Promise<void>((resolve) => open.close(() => resolve()))
  }
  if (dir !== '') rmSync(dir, { recursive: true, force: true })
})

const registry = (notes: string[]): Server => {
  dir = mkdtempSync(path.join(tmpdir(), 'registry-server-error-'))
  server = createRegistry({ store: new RegistryStore(dir), log: new TransparencyLog(dir), note: (message) => notes.push(message) })
  return server
}

describe('an error of the registry’s own server', () => {
  it('is a note while it listens, and the next request is answered', async () => {
    const notes: string[] = []
    const listening = registry(notes)
    await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve))
    expect(() => listening.emit('error', failed('EMFILE'))).not.toThrow()
    expect(notes).toEqual(['http server: EMFILE'])
    const answer = await fetch(`http://127.0.0.1:${(listening.address() as AddressInfo).port}/v1/health`)
    expect(answer.status).toBe(200)
  })

  it('is thrown before it listens: a port it cannot have still ends the start', () => {
    const notes: string[] = []
    expect(() => registry(notes).emit('error', failed('EADDRINUSE'))).toThrow('EADDRINUSE')
    expect(notes).toEqual([])
  })
})
