// WHAT THE MACHINE TELLS ITS OWNER AS IT HAPPENS, ON EVERY DEVICE OF THE OWNER'S.
//
// A Magpie switch that moved and a served door another machine took were told to the
// machine's own window (webContents.send) and to no other device: a phone showing the
// switches, or the notice, did not follow. They ride the stream too now (mobile-api.ts ·
// ownerBus), for the owner's pairing and nobody else's.
// See postmortem/2026-12-25-the-same-machine-is-a-different-app-from-each-device.md.
import { EventEmitter } from 'node:events'
import type http from 'node:http'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { handleMobileApi, OWNER_TOLD, type MobileApiDeps } from '../src/main/mobile-api'

const ROOT = 'the-root-pairing-token-abcdefgh'
const WALL = 'the-read-only-wall-token-abcdefg'

/** A stream opened with these headers: what was written to it, and its close. */
async function stream(headers: Record<string, string>, ownerBus: EventEmitter): Promise<{ written: () => string; close: () => void }> {
  const request = new EventEmitter() as unknown as http.IncomingMessage
  request.method = 'GET'
  request.headers = headers
  request.url = '/api/events'
  let written = ''
  const response = Object.assign(new EventEmitter(), {
    req: request,
    writableEnded: false,
    destroyed: false,
    writeHead() {
      return response
    },
    write(chunk: string) {
      written += chunk
      return true
    },
    end() {
      return response
    }
  }) as unknown as http.ServerResponse
  const store = Object.assign(new EventEmitter(), {
    focusedState: { name: 'ws', dir: '/tmp', nodes: [], connections: [] }
  })
  const deps = {
    store,
    turns: Object.assign(new EventEmitter(), { list: () => [] }),
    ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'ws' }) },
    pairingToken: ROOT,
    wallToken: WALL,
    ownerBus
  } as unknown as MobileApiDeps
  expect(await handleMobileApi(request, response, new URL('/api/events', 'http://lan.local'), deps)).toBe(true)
  return {
    written: () => written,
    close: () => {
      request.emit('close')
      response.emit('close')
    }
  }
}

describe('what the machine tells its owner, on a device’s stream', () => {
  it('reaches the owner’s paired device, by the names the app reads', async () => {
    const bus = new EventEmitter()
    const paired = await stream({ authorization: `Bearer ${ROOT}` }, bus)
    bus.emit('launch-live', { magpie: true, magpieRemote: false })
    bus.emit('serving-moved', { slug: 'reviewers', team: 'Reviewers', by: 'studio' })
    expect(paired.written()).toContain('event: launch-live\ndata: {"magpie":true,"magpieRemote":false}')
    expect(paired.written()).toContain('event: serving-moved\ndata: {"slug":"reviewers","team":"Reviewers","by":"studio"}')
    paired.close()
    expect(bus.listenerCount('launch-live') + bus.listenerCount('serving-moved')).toBe(0)
  })

  it('reaches nobody else: the wall’s reader hears none of it', async () => {
    const bus = new EventEmitter()
    const wall = await stream({ authorization: `Bearer ${WALL}` }, bus)
    bus.emit('launch-live', { magpie: false, magpieRemote: false })
    bus.emit('serving-moved', { slug: 'reviewers', team: 'Reviewers', by: 'studio' })
    expect(wall.written()).not.toContain('launch-live')
    expect(wall.written()).not.toContain('serving-moved')
    expect(wall.written()).not.toContain('reviewers')
    wall.close()
  })

  it('is said by main in the same breath as to its own window, and read by the app’s stream', () => {
    const main = readFileSync('src/main/index.ts', 'utf8')
    expect(main).toMatch(/webContents\.send\('launch-live', values\)\n\s+ownerBus\.emit\('launch-live', values\)/)
    expect(main).toMatch(/webContents\.send\('serving:moved', \{ slug: door\.slug, team: door\.team, by: door\.by \}\)\n\s+\}\n\s+ownerBus\.emit\('serving-moved', \{ slug: door\.slug, team: door\.team, by: door\.by \}\)/)
    const app = readFileSync('native/core/source/source.go', 'utf8')
    for (const name of OWNER_TOLD) expect(app).toContain(`case "${name}":`)
  })
})
