import { describe, expect, it, vi } from 'vitest'
import { createRoomGuestDoor, roomGuestAddressOf, roomGuestUrl } from '../src/main/room/room-guest-door'
import { parseGuestFetchAsk } from '../src/main/machine-guest'

/**
 * THE MEMBER'S ROOM DOOR (room-guest-door.ts): the native window draws another
 * account's room as its own app, and every call it makes goes through here —
 * only a member's route, down the relay as this member's (the client adds the
 * pass and the proof), nothing behind the owner's lock.
 */

const SANDBOX = '5c0ffee0-1234-4abc-9def-0123456789ab'

function door(locked = false) {
  const fetch = vi.fn(async (_room: { owner: string; deviceId: string }, _method: string, route: string, _init?: unknown) =>
    new Response(JSON.stringify({ route }), { status: 200, headers: { 'content-type': 'application/json' } })
  )
  return { fetch, door: createRoomGuestDoor({ client: { fetch }, locked: () => locked }) }
}

describe('the room door’s addresses', () => {
  it('reads the sandbox, its owner and the route, query kept', () => {
    expect(roomGuestAddressOf(roomGuestUrl('mira', SANDBOX, '/api/terminal/t1/stream?limit=20'))).toEqual({ owner: 'mira', deviceId: SANDBOX, route: 'api/terminal/t1/stream?limit=20' })
  })

  it('is nothing for another scheme, a non-device host, an owner that is no handle, or a credential in the url', () => {
    for (const url of [
      `cookrew-machine://${SANDBOX}/@mira/api/workspace`,
      'cookrew-room://not-a-device/@mira/api/workspace',
      `cookrew-room://${SANDBOX}/mira/api/workspace`,
      `cookrew-room://${SANDBOX}/@Mira!/api/workspace`,
      `cookrew-room://x:y@${SANDBOX}/@mira/api/workspace`,
      `cookrew-room://${SANDBOX}/@mira/`
    ]) {
      expect(roomGuestAddressOf(url), url).toBeNull()
    }
  })

  it('the window’s ask is checked against the room door’s addresses, not a machine’s', () => {
    const ask = { url: roomGuestUrl('mira', SANDBOX, 'api/workspace'), method: 'GET', headers: {} }
    expect(parseGuestFetchAsk(ask)).toBeNull()
    expect(parseGuestFetchAsk(ask, (url) => roomGuestAddressOf(url) !== null)).not.toBeNull()
  })
})

describe('what the room door carries', () => {
  it('a member’s canvas read, with the accept the window asked for', async () => {
    const d = door()
    const answer = await d.door.handle(new Request(roomGuestUrl('mira', SANDBOX, 'api/events'), { headers: { accept: 'text/event-stream' } }))
    expect(answer.status).toBe(200)
    expect(d.fetch).toHaveBeenCalledWith({ owner: 'mira', deviceId: SANDBOX }, 'GET', 'api/events', expect.objectContaining({ accept: 'text/event-stream' }))
  })

  it('a line said in the room, its body as sent', async () => {
    const d = door()
    await d.door.handle(new Request(roomGuestUrl('mira', SANDBOX, 'api/room/messages'), { method: 'POST', body: JSON.stringify({ text: '@agent hi' }) }))
    expect(d.fetch.mock.calls[0][3]).toEqual(expect.objectContaining({ body: '{"text":"@agent hi"}' }))
  })

  it('never a key, a resize, a file or any route off the member’s table', async () => {
    const d = door()
    for (const [method, route] of [
      ['POST', 'api/terminal/t1/raw'],
      ['POST', 'api/terminal/t1/input'],
      ['POST', 'api/terminal/t1/resize'],
      ['GET', 'api/files/raw?path=/etc/passwd'],
      ['GET', 'api/secrets'],
      ['PUT', 'api/workspace'],
      ['DELETE', 'api/nodes/t1']
    ]) {
      expect((await d.door.handle(new Request(roomGuestUrl('mira', SANDBOX, route), { method, ...(method === 'GET' ? {} : { body: '{}' }) }))).status, `${method} ${route}`).toBe(404)
    }
    expect(d.fetch).not.toHaveBeenCalled()
  })

  it('nothing behind the owner’s lock, and an offline relay is said as offline', async () => {
    const locked = door(true)
    expect((await locked.door.handle(new Request(roomGuestUrl('mira', SANDBOX, 'api/workspace')))).status).toBe(423)
    expect(locked.fetch).not.toHaveBeenCalled()
    const offline = createRoomGuestDoor({ client: { fetch: async () => null }, locked: () => false })
    expect((await offline.handle(new Request(roomGuestUrl('mira', SANDBOX, 'api/workspace')))).status).toBe(502)
  })
})
