// THE MEMBER SURFACE (Room UX v5 §3): the one table of routes a room's member
// may reach (relay, gate, door and client alike) with no browser action on it,
// the guest gate holding a pass to it, which browser card a member may see
// (fail closed), the member's desktop asking only its routes, and the member's
// view drawing agent, note and an opened browser's picture, never a terminal. House pattern for the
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
import { memberBrowserAccess, memberNoteAccess, parseMemberCards, type MemberCard } from '../src/shared/room-cards'
import { chatErrorOf, chatErrorSentence, memberCardKind, memberMaySee, ROOM_CHAT_COPY } from '../src/shared/room-chat'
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
  ['GET', 'api/room/cards/n_1/note']
]

const REFUSED: [string, string][] = [
  // no note written by a guest
  ['POST', 'api/room/cards/n_1/note'],
  // no browser action at all
  ['POST', 'api/room/cards/b-1/navigate'],
  ['POST', 'api/room/cards/b-1/click'],
  ['POST', 'api/room/cards/b-1/type'],
  ['POST', 'api/room/cards/b-1/key'],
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
    expect(guestRouteOf('get', 'api/room/cards/n-1/note')).toEqual({ name: 'note', cardId: 'n-1' })
    expect(guestRouteOf('post', 'api/room/cards/n-1/note')).toBeNull()
    expect(guestRouteOf('post', 'api/room/cards/b-1/click')).toBeNull()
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
      ['GET', '/api/room/cards/n_1/note']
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
      ['GET', '/api/secrets'],
      ['POST', '/api/room/cards/b-1/navigate'],
      ['POST', '/api/room/cards/b-1/click'],
      ['POST', '/api/room/cards/n_1/note']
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

})

describe('which browser card a member may see (memberBrowserAccess): fail closed', () => {
  const open = (urls: string[], over: { granted?: boolean; credentials?: 'none' | 'present' | 'unknown' } = {}) =>
    memberBrowserAccess({ urls, granted: over.granted ?? true, credentials: over.credentials ?? 'none' })

  it('only a card the owner opened, every tab a plain public page, no logins', () => {
    expect(open(['https://github.com/cookrew/app/pull/128', 'http://example.com/docs'])).toEqual({ ok: true })
    expect(open(['https://github.com'], { granted: false })).toEqual({ ok: false, why: 'not_granted' })
    expect(open(['https://github.com'], { credentials: 'unknown' })).toEqual({ ok: false, why: 'credentials' })
    expect(open(['https://github.com'], { credentials: 'present' })).toEqual({ ok: false, why: 'credentials' })
    expect(open([])).toEqual({ ok: false, why: 'not_plain_web' })
  })

  it('no device address in any tab: screen, window, adb, vphone, cam, and every other scheme', () => {
    for (const url of ['screen://main', 'window://42', 'adb://pixel', 'vphone://1', 'cam://front', 'file:///etc/passwd', 'chrome://settings', 'javascript:alert(1)', 'data:text/html,x', 'about:blank', 'ws://example.com']) {
      expect(open(['https://github.com', url]), url).toEqual({ ok: false, why: 'not_plain_web' })
    }
    expect(open(['https://user:pw@example.com'])).toEqual({ ok: false, why: 'not_plain_web' })
  })

  it('no loopback, private, link-local or local name, in any spelling', () => {
    for (const url of [
      'http://127.0.0.1:4310/',
      'http://localhost:8643/',
      'http://app.localhost/',
      'http://2130706433/',
      'http://0x7f.1/',
      'http://017700000001/',
      'http://10.0.0.1/',
      'http://192.168.1.1/admin',
      'http://172.16.0.1/',
      'http://169.254.169.254/latest/meta-data',
      'http://100.64.0.1/',
      'http://0.0.0.0/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[fe80::1]/',
      'http://[fd00::1]/',
      'http://8.8.8.8/',
      'http://router/',
      'http://nas.local/',
      'http://admin.internal/',
      'http://printer.home.arpa/'
    ]) {
      expect(open([url]), url).toEqual({ ok: false, why: 'private_address' })
    }
  })
})

describe('the member’s desktop asks only its routes (room-cards-client.ts)', () => {
  const client = (answer: RoomCallAnswer | null) => {
    const reach = vi.fn(async (_device: string, _method: 'GET' | 'POST', _route: string, _body?: Record<string, unknown>) => answer)
    return { reach, cards: createRoomCardsClient({ reach }) }
  }

  it('reads cards, a picture and a note on the room’s card routes only, and writes nothing', async () => {
    const { reach, cards } = client({ status: 200, body: { workspace: 'main', cards: [] } })
    expect(await cards.cards('sand-1')).toEqual({ ok: true, value: { workspace: 'main', cards: [] } })
    await cards.thumb('sand-1', 'b-1')
    await cards.note('sand-1', 'n-1')
    expect(reach.mock.calls.map(([device, method, route, body]) => [device, method, route, body])).toEqual([
      ['sand-1', 'GET', 'api/room/cards', undefined],
      ['sand-1', 'GET', 'api/room/cards/b-1/thumb', undefined],
      ['sand-1', 'GET', 'api/room/cards/n-1/note', undefined]
    ])
    for (const [method, route] of reach.mock.calls.map(([, m, r]) => [m, r])) expect(isGuestRoute(method, route)).toBe(true)
    expect('browse' in cards).toBe(false)
    expect('writeNote' in cards).toBe(false)
  })

  it('sends nothing for a bad id; a member taken off the list reads as removed', async () => {
    const { reach, cards } = client(null)
    expect(await cards.note('sand-1', '../x')).toEqual({ ok: false, error: 'no_room' })
    expect(await cards.thumb('sand-1', 'b/1')).toEqual({ ok: false, error: 'no_room' })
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

  it('says what is shared, and the trust boundary, without promising what the agent cannot keep', () => {
    const lede = ROOM_CHAT_COPY.memberLede('anvztor')
    expect(lede).toBe('Shared with you by @anvztor — you can chat here; only @anvztor asks the agent. The terminal, notes and browsers are not shared.')
    expect(ROOM_CHAT_COPY.memberHint).not.toContain('@agent')
    expect(html).toContain('Shared with you by @anvztor')
    // The agent reads the sandbox's files and answers anyone: nothing says files are kept from the room.
    for (const said of [lede, ROOM_CHAT_COPY.canDo, ROOM_CHAT_COPY.cannotDo]) {
      expect(said).not.toMatch(/files (are|is) not shared|take files out|cannot (see|read|take)[^.]*\bfiles?\b/i)
    }
    expect(ROOM_CHAT_COPY.cannotDo).toContain('They cannot ask the agent (only you do)')
    expect(ROOM_CHAT_COPY.cannotDo).toContain('it can read every file in this sandbox')
  })

  it('draws the agent’s CHAT, an opened browser as a picture only, and the note; no terminal and no LIVE', () => {
    expect(html).toContain('data-card-kind="agent"')
    expect(html).toContain('the room’s CHAT')
    expect(html).toContain('data-card-kind="browser"')
    expect(html).toContain(ROOM_CHAT_COPY.browserViewOnly)
    // Nothing to drive a browser with.
    expect(html).not.toContain('Chrome address')
    expect(html).not.toContain('Type into')
    expect(html).not.toContain('>GO<')
    expect(html).toContain('data-card-kind="note"')
    expect(html).toContain('note · 3 lines')
    expect(html).not.toContain('data-card-kind="terminal"')
    expect(html).not.toContain('zsh-terminal')
    expect(html).not.toMatch(/\bLIVE\b/)
    expect(sideCards(cards).map((one) => one.id)).toEqual(['b-1', 'n-1'])
  })

  it('an ended or removed view keeps the cards and shows no live picture; a note is read only, always', () => {
    const closed = renderToStaticMarkup(<MemberCanvas owner="anvztor" deviceId="sand-1" cards={cards} closed={true} api={{}} chat={null} />)
    expect(closed).toContain('No live picture: this room is closed.')
    for (const markup of [html, closed]) {
      expect(markup).toContain('read only')
      expect(markup).not.toContain('<textarea')
      expect(markup).not.toContain('SAVE')
    }
  })
})

describe('a member’s @agent, refused, is said as such', () => {
  it('reads the sandbox’s 403 agent_owner_only as its own sentence, not as removed', () => {
    expect(chatErrorOf(403, { error: 'agent_owner_only' })).toBe('agent_owner_only')
    expect(chatErrorSentence('agent_owner_only', 'anvztor')).toBe('Only @anvztor can ask the agent in this room.')
    expect(chatErrorOf(403, { error: 'This room is for its members.' })).toBe('removed')
  })
})

describe('which note a member may read (memberNoteAccess): fail closed', () => {
  const facts = (over: Partial<Parameters<typeof memberNoteAccess>[0]> = {}) => memberNoteAccess({ granted: true, locked: false, name: 'plan', customName: null, content: 'steps', ...over })

  it('only a note the owner opened, not locked, no secrets note', () => {
    expect(facts()).toEqual({ ok: true })
    expect(facts({ granted: false })).toEqual({ ok: false, why: 'not_granted' })
    expect(facts({ locked: true })).toEqual({ ok: false, why: 'locked' })
    for (const over of [{ name: 'Secrets' }, { name: 'secrets ' }, { customName: 'SECRETS' }, { content: 'deploy\n🔒 aws-key\nthen' }, { content: '  🔒 github-token' }]) {
      expect(facts(over), JSON.stringify(over)).toEqual({ ok: false, why: 'secrets' })
    }
    // A locked or secrets note stays closed whatever a grant says.
    expect(facts({ locked: true, granted: true }).ok).toBe(false)
    expect(facts({ name: 'Secrets', granted: true }).ok).toBe(false)
  })
})

describe('an outage is said as one', () => {
  it('reads members_unknown and room_state_unknown as unchecked, never as removed', () => {
    expect(chatErrorOf(503, { error: 'members_unknown' })).toBe('unchecked')
    expect(chatErrorOf(503, { error: 'room_state_unknown', why: 'unreachable' })).toBe('unchecked')
    expect(chatErrorSentence('unchecked', 'anvztor')).toContain('cannot check this room with cookrew.dev')
    expect(chatErrorOf(401, { error: 'This room is for its members.' })).toBe('removed')
  })
})
