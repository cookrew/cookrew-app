import { describe, expect, it } from 'vitest'
import { remoteMachineCall } from '../src/shared/remote-machine-calls'
import { SHARE_PART_BODY_MAX, SHARE_PATCH_ANSWER_MAX } from '../src/shared/sandbox-share'

/**
 * WORKING IN ANOTHER MACHINE FROM THIS ONE'S ZOOM VIEW (owner 2026-11-10, B):
 * this machine relays to another of the account only the calls a card needs,
 * the watch's own (watch-routes.ts), never a shell or anything else.
 */

describe('the calls one machine may make on another', () => {
  it('reads its cards, whole or for one workspace', () => {
    expect(remoteMachineCall('GET', 'api/watch/cards')).toEqual({ method: 'GET', route: 'api/watch/cards', binary: false })
    expect(remoteMachineCall('GET', 'api/watch/cards?workspace=w-1')?.route).toBe('api/watch/cards?workspace=w-1')
  })

  it('reads them lean, as the zoom view draws them: tiles alone, or a crew with one card’s whole reply (bytes 0.6.2)', () => {
    for (const route of ['api/watch/cards?cards=0', 'api/watch/cards?workspace=w-1&full=none', 'api/watch/cards?workspace=w-1&full=t-1']) {
      expect(remoteMachineCall('GET', route)?.route, route).toBe(route)
    }
    for (const route of ['api/watch/cards?cards=1', 'api/watch/cards?full=none', 'api/watch/cards?workspace=w-1&full=', 'api/watch/cards?workspace=w-1&full=../x', 'api/watch/cards?cards=0&workspace=w-1']) {
      expect(remoteMachineCall('GET', route), route).toBeNull()
    }
  })

  it('answers, replies to and stops agents on it, from the card on the devices stop', () => {
    for (const route of ['api/terminal/abc-1/input', 'api/terminal/abc-1/menu', 'api/terminal/abc-1/seen', 'api/watch/card/abc-1/stop']) {
      expect(remoteMachineCall('POST', route), route).not.toBeNull()
    }
  })

  // Inside that machine its own app works it, as the console does (main/machine-guest.ts): what only
  // the old in-window stops asked (a new agent, an item's words and input, a screen's control) is gone.
  it('starts no agent, reads or touches no item, takes no screen: that is the machine’s own app now', () => {
    for (const [method, route] of [
      ['POST', 'api/watch/new'],
      ['POST', 'api/watch/new?seat=w-1'],
      ['POST', 'api/watch/item/b1/input'],
      ['GET', 'api/watch/item/n1'],
      ['POST', 'api/use/sources/control?seat=w-1'],
      ['POST', 'api/use/sources/unlock?seat=w-1']
    ] as const) {
      expect(remoteMachineCall(method, route), `${method} ${route}`).toBeNull()
    }
  })

  // A sandbox host's devices view, from another machine (main/sandbox-host/routes.ts): exactly three routes.
  it('lists, makes and takes away a host’s sandboxes, and nothing near them', () => {
    expect(remoteMachineCall('GET', 'api/sandboxes')).toEqual({ method: 'GET', route: 'api/sandboxes', binary: false })
    expect(remoteMachineCall('POST', 'api/sandboxes')).toEqual({ method: 'POST', route: 'api/sandboxes', binary: false })
    expect(remoteMachineCall('POST', 'api/sandboxes/isb-123_x/destroy')?.route).toBe('api/sandboxes/isb-123_x/destroy')
    for (const [method, route] of [
      ['GET', 'api/sandboxes/isb-1/destroy'],
      ['POST', 'api/sandboxes/isb-1'],
      ['POST', 'api/sandboxes/../x/destroy'],
      ['POST', 'api/sandboxes/isb-1/destroy?x=1'],
      ['GET', 'api/sandboxes?all=1'],
      ['POST', 'api/sandboxes/isb-1/join-code'],
      ['DELETE', 'api/sandboxes/isb-1']
    ] as const) {
      expect(remoteMachineCall(method, route), `${method} ${route}`).toBeNull()
    }
  })

  // A workspace shared into a sandbox device (main/sandbox-share/): exactly three routes, each with its own size.
  it('sends a share’s parts and done, reads its patch back, and nothing near them', () => {
    const id = 'Abc_def-0123456789ABCD'
    expect(remoteMachineCall('POST', `api/share/${id}/part`)).toEqual({ method: 'POST', route: `api/share/${id}/part`, binary: false, bodyMax: SHARE_PART_BODY_MAX })
    expect(remoteMachineCall('POST', `api/share/${id}/done`)).toEqual({ method: 'POST', route: `api/share/${id}/done`, binary: false })
    expect(remoteMachineCall('GET', 'api/share/my-app-abc123/patch')).toEqual({ method: 'GET', route: 'api/share/my-app-abc123/patch', binary: false, answerMax: SHARE_PATCH_ANSWER_MAX })
    for (const [method, route] of [
      ['GET', `api/share/${id}/part`],
      ['POST', 'api/share/my-app-abc123/patch'],
      ['POST', `api/share/${id.slice(1)}/part`],
      ['POST', `api/share/${id}x/part`],
      ['POST', `api/share/${id}/part?x=1`],
      ['POST', `api/share/${id}/files`],
      ['GET', 'api/share/../x-abc123/patch'],
      ['GET', 'api/share/My-App-abc123/patch'],
      ['GET', 'api/share/my-app/patch'],
      ['GET', 'api/share/my-app-abc123/patch?all=1'],
      ['GET', 'api/share'],
      ['POST', 'api/share/x-abc123/apply']
    ] as const) {
      expect(remoteMachineCall(method, route), `${method} ${route}`).toBeNull()
    }
    // Every other call keeps the ceilings main gives them.
    expect(remoteMachineCall('POST', 'api/terminal/t-1/input')).not.toHaveProperty('bodyMax')
    expect(remoteMachineCall('GET', 'api/watch/cards')).not.toHaveProperty('answerMax')
  })

  // A sandbox's room, for its owner (main/room/routes.ts): its card, a page of messages, its diff, a line said. No stream.
  it('reads and speaks in a sandbox’s room, and nothing near it', () => {
    expect(remoteMachineCall('GET', 'api/room')).toEqual({ method: 'GET', route: 'api/room', binary: false })
    for (const route of ['api/room/messages', 'api/room/messages?after=0', 'api/room/messages?after=123456789012345', 'api/room/diff']) {
      expect(remoteMachineCall('GET', route)?.route, route).toBe(route)
    }
    expect(remoteMachineCall('POST', 'api/room/messages')?.route).toBe('api/room/messages')
    for (const [method, route] of [
      ['GET', 'api/room/stream'],
      ['GET', 'api/room/stream?after=0'],
      ['POST', 'api/room'],
      ['POST', 'api/room/diff'],
      ['POST', 'api/room/messages?after=1'],
      ['GET', 'api/room/messages?after=-1'],
      ['GET', 'api/room/messages?after=1&limit=5'],
      ['GET', 'api/room/messages?after=1234567890123456'],
      ['GET', 'api/room/../watch/cards'],
      ['GET', 'api/room/'],
      ['GET', 'api/rooms'],
      ['GET', 'api/room/diff?x=1'],
      ['DELETE', 'api/room/messages']
    ] as const) {
      expect(remoteMachineCall(method, route), `${method} ${route}`).toBeNull()
    }
  })

  it('reads its pictures as bytes', () => {
    expect(remoteMachineCall('GET', 'api/watch/item/b1/frame?w=640')).toMatchObject({ binary: true })
    expect(remoteMachineCall('GET', 'api/watch/item/b1/frame?w=180&peek=1')).toMatchObject({ binary: true })
  })

  it('nothing else: no raw terminal input, no other route, no way out of the path, no other method', () => {
    for (const [method, route] of [
      ['POST', 'api/terminal/abc/raw'],
      ['POST', 'api/terminals'],
      ['GET', 'api/workspace'],
      ['GET', 'api/watch/cards/../../api/board'],
      ['GET', 'api/watch/item/..%2F..%2Fx/frame?w=1'],
      ['DELETE', 'api/watch/cards'],
      ['GET', 'api/watch/cards?workspace=w-1&x=../'],
      ['POST', 'api/watch/new?seat=../x'],
      ['POST', 'api/watch/code'],
      ['POST', 'api/watch/unpair'],
      ['GET', 'https://evil.example/api/watch/cards']
    ] as const) {
      expect(remoteMachineCall(method, route), `${method} ${route}`).toBeNull()
    }
  })
})

describe('what the zoom view asks another machine for (bytes 0.6.2)', () => {
  it('asks in the shapes the allow-list takes: tiles alone, a crew with no whole reply, or with the open card’s', async () => {
    const { cardsRoute } = await import('../src/renderer/src/zoom/use-remote-machine')
    expect(cardsRoute(null, null)).toBe('api/watch/cards?cards=0')
    expect(cardsRoute('w-1', null)).toBe('api/watch/cards?workspace=w-1&full=none')
    expect(cardsRoute('w-1', 't-9')).toBe('api/watch/cards?workspace=w-1&full=t-9')
    for (const route of [cardsRoute(null, null), cardsRoute('w-1', null), cardsRoute('w-1', 't-9')]) {
      expect(remoteMachineCall('GET', route)?.route, route).toBe(route)
    }
  })
})
