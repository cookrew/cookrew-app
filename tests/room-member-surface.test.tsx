// THE MEMBER SURFACE (Room UX v5 §3): the one table of routes a room's member
// may reach (relay, gate, door and client alike), the guest gate holding a pass
// to it, the member's desktop asking only its routes, and the member's view
// drawing agent, browser and note and never a terminal. House pattern for the
// view: renderToStaticMarkup, no jsdom.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { isGuestRoute as relayIsGuestRoute } from '../relay/src/canvas-policy'
import { createGuestGate } from '../src/main/room/guest-gate'
import { createRoomCardsClient } from '../src/main/room/room-cards-client'
import type { RoomCallAnswer } from '../src/main/room/room-chat'
import { verifyV2GuestPass } from '../src/main/v2-call-token'
import { MemberCanvas } from '../src/renderer/src/room-chat/MemberRoomView'
import { sideCards } from '../src/renderer/src/room-chat/MemberCards'
import { GUEST_ROUTES, guestRouteOf, isGuestPath, isGuestRoute } from '../src/shared/room-guest-routes'
import { memberUrl, parseMemberCards, type MemberCard } from '../src/shared/room-cards'
import { memberCardKind, memberMaySee, ROOM_CHAT_COPY } from '../src/shared/room-chat'
import { deviceKey, GUEST, GUEST_DEVICE, NOW, OWNER, proofHeader, registry, SANDBOX } from './support/room-fixtures'

const ALLOWED: [string, string][] = [
  ['GET', 'api/room'],
  ['GET', 'api/room/messages?after=0'],
  ['GET', 'api/room/messages?after=12&limit=50'],
  ['POST', 'api/room/messages'],
  ['GET', 'api/room/stream?after=3'],
  ['GET', 'api/room/diff'],
  ['GET', 'api/room/cards'],
  ['GET', 'api/room/cards/0b1c2d3e-aaaa-4bbb-8ccc-123456789abc/thumb'],
  ['POST', 'api/room/cards/b-1/navigate'],
  ['POST', 'api/room/cards/b-1/click'],
  ['POST', 'api/room/cards/b-1/type'],
  ['GET', 'api/room/cards/n_1/note'],
  ['POST', 'api/room/cards/n_1/note']
]

const REFUSED: [string, string][] = [
  // every terminal and LIVE route
  ['GET', 'api/terminal/t1/output'],
  ['POST', 'api/terminal/t1/input'],
  ['POST', 'api/terminal/t1/ask'],
  ['GET', 'api/terminal/t1/trace'],
  ['GET', 'api/terminal/t1/turns'],
  ['GET', 'api/terminal/t1/latest'],
  ['GET', 'api/terminal-session'],
  ['POST', 'api/terminals'],
  ['GET', 'api/events'],
  ['GET', 'api/state'],
  ['GET', 'api/workspace'],
  ['GET', 'api/watch/cards'],
  // files and diffs other than the room's
  ['GET', 'api/files/raw?path=/etc/passwd'],
  ['GET', 'api/files/list'],
  ['PUT', 'api/files/roots'],
  ['GET', 'api/artifact/a1'],
  ['GET', 'api/git'],
  ['GET', 'api/image'],
  // settings, secrets, the owner's own card routes, the sealed session
  ['GET', 'api/secrets'],
  ['GET', 'api/tuning'],
  ['GET', 'api/route'],
  ['POST', 'api/nodes/n_1'],
  ['GET', 'api/browser/b-1/thumb'],
  ['GET', 'api/browser/thumbs?ids=b-1'],
  ['GET', '~seal/hello'],
  // shapes off the table
  ['GET', 'api/roomy'],
  ['GET', 'api/room/'],
  ['GET', 'api/room/echo'],
  ['GET', 'api/room?x=1'],
  ['GET', 'api/room/diff?path=/etc'],
  ['GET', 'api/room/cards/b.1/thumb'],
  ['GET', 'api/room/cards/../../api/terminal/t1/output'],
  ['GET', 'api/room/cards/%2e%2e/thumb'],
  ['GET', 'api/room/cards/b-1/thumb?x=1'],
  ['GET', 'api/room/cards/b-1/evaluate'],
  ['POST', 'api/room/cards/b-1/snapshot'],
  ['GET', 'api/room/cards/b-1/navigate'],
  ['PUT', 'api/room/cards/n_1/note'],
  ['DELETE', 'api/room/cards/n_1/note'],
  ['GET', 'api/room/messages?after=<b>'],
  ['POST', 'api/room/cards']
]

describe('the member’s route table (shared/room-guest-routes.ts)', () => {
  it('passes the room’s chat and the agent, browser and note card routes, each by its method', () => {
    for (const [method, route] of ALLOWED) expect(isGuestRoute(method, route), `${method} ${route}`).toBe(true)
  })

  it('refuses every terminal, LIVE, file, setting and secret route, and every shape off the table', () => {
    for (const [method, route] of REFUSED) expect(isGuestRoute(method, route), `${method} ${route}`).toBe(false)
  })

  it('is the relay’s table too, so the two can never disagree', () => {
    for (const [method, route] of [...ALLOWED, ...REFUSED]) expect(relayIsGuestRoute(method, route), `${method} ${route}`).toBe(isGuestRoute(method, route))
  })

  it('names the card a route is for, and reads a request line the same way', () => {
    expect(guestRouteOf('post', 'api/room/cards/b-1/click')).toEqual({ name: 'click', cardId: 'b-1' })
    expect(guestRouteOf('GET', 'api/room/cards')).toEqual({ name: 'cards', cardId: null })
    expect(isGuestPath('GET', '/api/room/cards/n_1/note')).toBe(true)
    expect(isGuestPath('GET', 'api/room/cards/n_1/note')).toBe(false)
    expect(GUEST_ROUTES.every((one) => one.method === 'GET' || one.method === 'POST')).toBe(true)
  })
})

describe('the guest gate holds a pass to the table', () => {
  const gateFor = () => {
    const reg = registry([])
    const key = deviceKey()
    const gate = createGuestGate({ verify: async (pass) => verifyV2GuestPass(pass, reg.material, NOW), self: () => ({ username: OWNER, deviceId: SANDBOX }), now: () => NOW })
    let at = NOW
    const ask = (method: string, path: string) => {
      at += 1
      return { method, path, pass: reg.pass(key), proof: proofHeader(key, method, path, at), bridgedDeviceId: GUEST_DEVICE, hint: GUEST }
    }
    return { gate, ask }
  }

  it('admits a member to the card routes', async () => {
    const { gate, ask } = gateFor()
    for (const [method, path] of [
      ['GET', '/api/room/cards'],
      ['GET', '/api/room/cards/b-1/thumb'],
      ['POST', '/api/room/cards/b-1/navigate'],
      ['POST', '/api/room/cards/n_1/note']
    ]) {
      expect(await gate.admit(ask(method, path)), `${method} ${path}`).toMatchObject({ username: GUEST })
    }
  })

  it('admits no one to a terminal, LIVE or file route, with a perfectly good pass and proof', async () => {
    const { gate, ask } = gateFor()
    for (const [method, path] of [
      ['GET', '/api/terminal/t1/output'],
      ['POST', '/api/terminal/t1/input'],
      ['GET', '/api/events'],
      ['GET', '/api/files/raw?path=/etc/passwd'],
      ['GET', '/api/state'],
      ['GET', '/api/secrets']
    ]) {
      expect(await gate.admit(ask(method, path)), `${method} ${path}`).toBeNull()
    }
  })
})

describe('what a member may see', () => {
  it('the room’s agent, browsers and notes; every other terminal stays a terminal and is not seen', () => {
    expect(memberCardKind({ kind: 'terminal', id: 't-agent' }, 't-agent')).toBe('agent')
    expect(memberCardKind({ kind: 'terminal', id: 't-shell' }, 't-agent')).toBe('terminal')
    expect(memberCardKind({ kind: 'terminal', id: 't-agent' }, null)).toBe('terminal')
    expect(memberMaySee('agent') && memberMaySee('browser') && memberMaySee('note')).toBe(true)
    expect(memberMaySee('terminal')).toBe(false)
  })

  it('a sandbox’s answer is checked: a terminal in it is dropped', () => {
    const read = parseMemberCards({
      workspace: 'main',
      cards: [
        { kind: 'terminal', id: 't-shell', name: 'zsh' },
        { kind: 'agent', id: 't-agent', name: 'Claude', status: 'idle' },
        { kind: 'browser', id: 'b-1', name: 'Chrome', url: 'https://github.com', title: 'GitHub' },
        { kind: 'note', id: 'n-1', name: 'Notes', lines: 3 }
      ]
    })
    expect(read?.cards.map((one) => one.kind)).toEqual(['agent', 'browser', 'note'])
  })

  it('a member sends a browser only to http and https', () => {
    expect(memberUrl('github.com/cookrew')).toBe('https://github.com/cookrew')
    expect(memberUrl('http://localhost:3000/')).toBe('http://localhost:3000/')
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'screen://1', 'window://2', 'data:text/html,x', 'https://user:pw@x.dev', '', 'x'.repeat(3000)]) {
      expect(memberUrl(url), url).toBeNull()
    }
  })
})

describe('the member’s desktop asks only its routes (room-cards-client.ts)', () => {
  const client = (answer: RoomCallAnswer | null) => {
    const reach = vi.fn(async (_device: string, _method: 'GET' | 'POST', _route: string, _body?: Record<string, unknown>) => answer)
    return { reach, cards: createRoomCardsClient({ reach }) }
  }

  it('reads cards, drives a browser and writes a note on the room’s card routes', async () => {
    const { reach, cards } = client({ status: 200, body: { workspace: 'main', cards: [] } })
    expect(await cards.cards('sand-1')).toEqual({ ok: true, value: { workspace: 'main', cards: [] } })
    await cards.browse('sand-1', 'b-1', 'navigate', 'example.com')
    await cards.browse('sand-1', 'b-1', 'click', { fx: 0.2, fy: 0.9 })
    await cards.browse('sand-1', 'b-1', 'type', { text: 'hi', enter: true })
    await cards.writeNote('sand-1', 'n-1', 'new body')
    expect(reach.mock.calls.map(([device, method, route, body]) => [device, method, route, body])).toEqual([
      ['sand-1', 'GET', 'api/room/cards', undefined],
      ['sand-1', 'POST', 'api/room/cards/b-1/navigate', { url: 'https://example.com/' }],
      ['sand-1', 'POST', 'api/room/cards/b-1/click', { fx: 0.2, fy: 0.9 }],
      ['sand-1', 'POST', 'api/room/cards/b-1/type', { text: 'hi', enter: true }],
      ['sand-1', 'POST', 'api/room/cards/n-1/note', { content: 'new body' }]
    ])
    for (const [method, route] of reach.mock.calls.map(([, m, r]) => [m, r])) expect(isGuestRoute(method, route)).toBe(true)
  })

  it('sends nothing for a bad id, verb or address; a member taken off the list reads as removed', async () => {
    const { reach, cards } = client(null)
    expect(await cards.browse('sand-1', '../x', 'navigate', 'https://a.dev')).toEqual({ ok: false, error: 'bad_text' })
    expect(await cards.browse('sand-1', 'b-1', 'evaluate', 'document.cookie')).toEqual({ ok: false, error: 'bad_text' })
    expect(await cards.browse('sand-1', 'b-1', 'navigate', 'file:///etc/passwd')).toEqual({ ok: false, error: 'bad_text' })
    expect(reach).not.toHaveBeenCalled()
    expect(await cards.cards('sand-1')).toEqual({ ok: false, error: 'removed' })
    const refused = client({ status: 401, body: { error: 'This room is for its members.' } })
    expect(await refused.cards.note('sand-1', 'n-1')).toEqual({ ok: false, error: 'removed' })
  })
})

describe('the member’s view (MemberRoomView · MemberCanvas)', () => {
  const cards = [
    { kind: 'agent', id: 't-agent', name: 'Claude', status: 'idle' },
    { kind: 'browser', id: 'b-1', name: 'Chrome', url: 'https://github.com/cookrew/app/pull/128', title: 'PR 128' },
    { kind: 'note', id: 'n-1', name: 'Notes', lines: 3 },
    // A sandbox that sent one anyway: the view still draws no terminal.
    { kind: 'terminal', id: 't-shell', name: 'zsh-terminal' }
  ] as unknown as MemberCard[]
  const html = renderToStaticMarkup(<MemberCanvas owner="anvztor" deviceId="sand-1" cards={cards} closed={false} api={{}} chat={<p>the room’s CHAT</p>} />)

  it('says what is shared, in one banner', () => {
    expect(ROOM_CHAT_COPY.memberLede('anvztor')).toBe(
      'Shared with you by @anvztor — you can chat with the agent, use the browser and the notes; the terminal and files are not shared.'
    )
    expect(html).toContain('Shared with you by @anvztor — you can chat with the agent, use the browser and the notes; the terminal and files are not shared.')
  })

  it('draws the agent’s CHAT, the browser in its own frame and the note, and no terminal and no LIVE', () => {
    expect(html).toContain('data-card-kind="agent"')
    expect(html).toContain('the room’s CHAT')
    expect(html).toContain('data-card-kind="browser"')
    expect(html).toContain('aria-label="Chrome address"')
    expect(html).toContain('Type into Chrome')
    expect(html).toContain('data-card-kind="note"')
    expect(html).toContain('note · 3 lines')
    expect(html).not.toContain('data-card-kind="terminal"')
    expect(html).not.toContain('zsh-terminal')
    expect(html).not.toMatch(/\bLIVE\b/)
    expect(sideCards(cards).map((one) => one.id)).toEqual(['b-1', 'n-1'])
  })

  it('an ended or removed view keeps the cards but disables what would act', () => {
    const closed = renderToStaticMarkup(<MemberCanvas owner="anvztor" deviceId="sand-1" cards={cards} closed={true} api={{}} chat={null} />)
    expect(closed).toMatch(/aria-label="Chrome address" disabled=""/)
  })
})
