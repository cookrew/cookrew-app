// THE FIRST MINUTE IN A ROOM (2026-12-04). A member who had just joined said
// "进来不知道做啥 / 感觉加入了个寂寞": the room opened on a banner and an empty
// CHAT. Now a member's first visit to a Room opens on a welcome in the Room's
// own surface: who shared it, who is here, and the two or three things to do,
// each a press that does it. Dismissed, it stays gone for that Room. The owner
// is told in the shared card's CHAT when someone joins. House pattern:
// renderToStaticMarkup, no jsdom.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ConsoleRoomWelcome } from '../src/renderer/src/console/SelectedSandbox'
import { MemberCanvas } from '../src/renderer/src/room-chat/MemberRoomView'
import { RoomJoinedNotice } from '../src/renderer/src/room-chat/RoomJoinedNotice'
import { RoomWelcome } from '../src/renderer/src/room-chat/RoomWelcome'
import { focusMemberCard } from '../src/renderer/src/room-chat/room-welcome-actions'
import type { MemberCard } from '../src/shared/room-cards'
import type { ChatRoomNow } from '../src/shared/room-chat'
import type { RoomView } from '../src/shared/rooms'
import {
  JOINED_SEEN_MAX,
  joinedKeyOf,
  joinedNotice,
  markJoinedSeen,
  markWelcomeSeen,
  ROOM_WELCOME_COPY,
  welcomeSeen,
  welcomeSteps,
  WELCOME_SEEN_MAX,
  whoIsHere
} from '../src/shared/room-welcome'

const MEMBERS = [
  { username: 'anvztor', role: 'owner' as const },
  { username: 'pseudoyu', role: 'member' as const }
]

const note = (id: string): MemberCard => ({ kind: 'note', id, name: `Note ${id}`, lines: 2, author: 'anvztor' }) as MemberCard
const browser = (id: string, operable: boolean): MemberCard => ({ kind: 'browser', id, name: 'Browser', url: 'https://example.com', title: 'Example', operable, creator: 'anvztor' }) as MemberCard
const agent: MemberCard = { kind: 'agent', id: 'a1', name: 'Claude' } as MemberCard

describe('what the welcome says', () => {
  it('names who shared the Room, short and in English', () => {
    expect(ROOM_WELCOME_COPY.title('anvztor')).toBe('@anvztor shared')
    expect(ROOM_WELCOME_COPY.withYou).toBe('with you')
  })

  it('says who is here: the owner first, this account as you, a dot for whoever is in now', () => {
    expect(whoIsHere(MEMBERS, 'anvztor', 'pseudoyu', ['anvztor'])).toEqual([
      { username: 'anvztor', label: '@anvztor', owner: true, you: false, present: true },
      { username: 'pseudoyu', label: 'you', owner: false, you: true, present: false }
    ])
    // Who this account is may not be known (the desktop's window): everyone by name.
    expect(whoIsHere(MEMBERS, 'anvztor', null, []).map((one) => one.label)).toEqual(['@anvztor', '@pseudoyu'])
    // The owner is listed even where the list left them out, and first.
    expect(whoIsHere([{ username: 'pseudoyu', role: 'member' }], 'anvztor', null, [])[0].username).toBe('anvztor')
  })
})

describe('the things to do, each one a real press', () => {
  it('chat first; without collaboration, says only the owner asks the agent (no promise a member cannot keep)', () => {
    const [chat] = welcomeSteps({ owner: 'anvztor', collab: false, cards: [] })
    expect(chat.kind).toBe('chat')
    expect(chat.line).toContain('Only @anvztor asks the agent')
    expect(chat.line).not.toMatch(/type @agent/i)
  })

  it('with collaboration on, the chat step hints @agent', () => {
    const [chat] = welcomeSteps({ owner: 'anvztor', collab: true, cards: [] })
    expect(chat.line).toMatch(/@agent/)
    expect(chat.prefill).toBe('@agent ')
  })

  it('notes: open them when there are some, start one when there are none', () => {
    expect(welcomeSteps({ owner: 'anvztor', collab: false, cards: [note('n1')] }).find((s) => s.kind === 'notes')?.action).toBe('OPEN NOTES')
    expect(welcomeSteps({ owner: 'anvztor', collab: false, cards: [] }).find((s) => s.kind === 'notes')?.action).toBe('NEW NOTE')
  })

  it('a browser step only when the Room has a browser, saying whether this member may use it', () => {
    expect(welcomeSteps({ owner: 'anvztor', collab: false, cards: [agent, note('n1')] }).map((s) => s.kind)).toEqual(['chat', 'notes'])
    const watch = welcomeSteps({ owner: 'anvztor', collab: false, cards: [browser('b1', false)] }).find((s) => s.kind === 'browser')
    expect(watch?.line).toContain('@anvztor can let you use it')
    const use = welcomeSteps({ owner: 'anvztor', collab: false, cards: [browser('b1', true)] }).find((s) => s.kind === 'browser')
    expect(use?.line).toMatch(/You can use it/)
  })

  it('at most three, and every line short', () => {
    const steps = welcomeSteps({ owner: 'anvztor', collab: true, cards: [note('n1'), browser('b1', true), browser('b2', false)] })
    expect(steps).toHaveLength(3)
    for (const step of steps) expect(step.line.length).toBeLessThanOrEqual(80)
  })
})

describe('shown again only for a new Room', () => {
  it('a Room dismissed is seen; another Room is not', () => {
    const raw = markWelcomeSeen(null, 'room-1')
    expect(welcomeSeen(raw, 'room-1')).toBe(true)
    expect(welcomeSeen(raw, 'room-2')).toBe(false)
    expect(welcomeSeen(null, 'room-1')).toBe(false)
  })

  it('a stored list that is not one is no list, and the list is kept short, newest kept', () => {
    expect(welcomeSeen('{"no":1}', 'room-1')).toBe(false)
    expect(welcomeSeen('not json', 'room-1')).toBe(false)
    let raw: string | null = null
    for (let i = 0; i < WELCOME_SEEN_MAX + 5; i += 1) raw = markWelcomeSeen(raw, `room-${i}`)
    expect(JSON.parse(raw ?? '[]')).toHaveLength(WELCOME_SEEN_MAX)
    expect(welcomeSeen(raw, `room-${WELCOME_SEEN_MAX + 4}`)).toBe(true)
    expect(welcomeSeen(raw, 'room-0')).toBe(false)
  })

  it('marking twice keeps one entry', () => {
    const once = markWelcomeSeen(null, 'room-1')
    expect(markWelcomeSeen(once, 'room-1')).toBe(once)
  })
})

describe('the welcome, as drawn', () => {
  const steps = welcomeSteps({ owner: 'anvztor', collab: false, cards: [note('n1'), browser('b1', false)] })
  const html = renderToStaticMarkup(
    <RoomWelcome owner="anvztor" workspace="Sandbox 1" here={whoIsHere(MEMBERS, 'anvztor', 'pseudoyu', ['anvztor'])} steps={steps.map((step) => ({ ...step, onPress: () => undefined }))} onDismiss={() => undefined} />
  )

  it('says who shared what, and who is here', () => {
    expect(html).toContain('@anvztor shared')
    expect(html).toContain('<b>Sandbox 1</b>')
    expect(html).toContain('with you')
    expect(html).toContain('@anvztor')
    expect(html).toContain('you')
    expect(html).toContain('data-present=""')
  })

  it('has one button per step, and a way to dismiss it', () => {
    expect(html.match(/data-welcome-step="/g)).toHaveLength(3)
    expect(html).toContain('SAY HELLO')
    expect(html).toContain('OPEN NOTES')
    expect(html).toContain('OPEN BROWSER')
    expect(html).toContain('GOT IT')
    expect(html).toContain('aria-label="Welcome to this Room"')
  })

  it('a step that leaves the page is a link, opened beside it', () => {
    const link = renderToStaticMarkup(
      <RoomWelcome owner="anvztor" workspace="main" here={[]} steps={[{ kind: 'app', action: 'GET THE APP', line: 'x', href: 'https://cookrew.dev/' }]} onDismiss={() => undefined} />
    )
    expect(link).toMatch(/<a [^>]*href="https:\/\/cookrew\.dev\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/)
  })

  it('stands in the member’s canvas in place of the banner while it shows; the banner is back once it is gone', () => {
    const shown = renderToStaticMarkup(<MemberCanvas owner="anvztor" deviceId="sb-1" cards={[]} closed={false} api={{}} chat={null} welcome={<p className="probe">welcome</p>} />)
    expect(shown).toContain('class="probe"')
    expect(shown).not.toContain('cr-member-banner')
    const gone = renderToStaticMarkup(<MemberCanvas owner="anvztor" deviceId="sb-1" cards={[]} closed={false} api={{}} chat={null} />)
    expect(gone).toContain('cr-member-banner')
  })
})

describe('a step’s press reaches the card it names', () => {
  const fakeRoot = (found: Record<string, { focus: () => void; scrollIntoView: () => void } | null>): ParentNode =>
    ({ querySelector: (selector: string) => found[selector] ?? null }) as unknown as ParentNode

  it('a note: its words, scrolled to and focused', () => {
    const words = { focus: vi.fn(), scrollIntoView: vi.fn() }
    const card = { focus: vi.fn(), scrollIntoView: vi.fn() }
    expect(focusMemberCard(fakeRoot({ '[data-card-kind="note"]': card, '[data-card-kind="note"] textarea': words }), 'note')).toBe(true)
    expect(card.scrollIntoView).toHaveBeenCalled()
    expect(words.focus).toHaveBeenCalled()
  })

  it('a browser: its address when this member may use it, else the card itself', () => {
    const card = { focus: vi.fn(), scrollIntoView: vi.fn() }
    expect(focusMemberCard(fakeRoot({ '[data-card-kind="browser"]': card }), 'browser')).toBe(true)
    expect(card.focus).toHaveBeenCalled()
  })

  it('nothing there: says so, presses nothing', () => {
    expect(focusMemberCard(fakeRoot({}), 'note')).toBe(false)
  })
})

describe('the owner hears who joined, in the shared card’s CHAT', () => {
  const room = (over: Partial<ChatRoomNow> = {}): ChatRoomNow => ({
    role: 'owner',
    roomId: null,
    deviceId: null,
    owner: 'anvztor',
    workspace: 'main',
    state: 'open',
    members: [{ username: 'anvztor', role: 'owner' }],
    present: [],
    cardId: 'c1',
    agentName: 'Claude',
    collab: false,
    ...over
  })

  it('nothing while the owner is alone', () => {
    expect(joinedNotice(room().members, 'anvztor', [])).toBeNull()
  })

  it('the first member: one line', () => {
    expect(joinedNotice(MEMBERS, 'anvztor', [])?.text).toBe('@pseudoyu joined the Room')
  })

  it('more than one, said as one line; whoever was told already is not said again', () => {
    const three = [...MEMBERS, { username: 'mira', role: 'member' as const }, { username: 'carol', role: 'member' as const }]
    expect(joinedNotice(three.slice(0, 3), 'anvztor', [])?.text).toBe('@pseudoyu and @mira joined the Room')
    expect(joinedNotice(three, 'anvztor', [])?.text).toBe('@pseudoyu, @mira and 1 more joined the Room')
    expect(joinedNotice(three, 'anvztor', ['pseudoyu', 'mira'])?.text).toBe('@carol joined the Room')
    expect(joinedNotice(three, 'anvztor', ['pseudoyu', 'mira', 'carol'])).toBeNull()
  })

  it('remembered per Room and card, the list kept short', () => {
    const key = joinedKeyOf(room())
    expect(key).toBe('anvztor/main/c1')
    const raw = markJoinedSeen(null, key, ['pseudoyu'])
    expect(JSON.parse(raw)[key]).toEqual(['pseudoyu'])
    let many: string | null = null
    for (let i = 0; i < JOINED_SEEN_MAX + 3; i += 1) many = markJoinedSeen(many, `k${i}`, ['x'])
    expect(Object.keys(JSON.parse(many ?? '{}'))).toHaveLength(JOINED_SEEN_MAX)
  })

  it('as drawn: the line and a way to put it away; nothing for a member or an empty Room', () => {
    const html = renderToStaticMarkup(<RoomJoinedNotice room={room({ members: MEMBERS })} seen={[]} onSeen={() => undefined} />)
    expect(html).toContain('@pseudoyu joined the Room')
    expect(html).toContain('role="status"')
    expect(html).toContain('aria-label="Dismiss"')
    expect(renderToStaticMarkup(<RoomJoinedNotice room={room({ members: MEMBERS, role: 'member' })} seen={[]} onSeen={() => undefined} />)).toBe('')
    expect(renderToStaticMarkup(<RoomJoinedNotice room={room()} seen={[]} onSeen={() => undefined} />)).toBe('')
    expect(renderToStaticMarkup(<RoomJoinedNotice room={null} seen={[]} onSeen={() => undefined} />)).toBe('')
  })
})

describe('the welcome on the console, under the selected sandbox', () => {
  const view = (over: Partial<RoomView> = {}): RoomView => ({
    id: 'room-1',
    deviceId: 'sb-1',
    account: 'anvztor',
    workspace: 'main',
    owner: 'anvztor',
    members: MEMBERS,
    state: 'open',
    createdAt: 1,
    endsAt: 2,
    lastMessageAt: 0,
    ...over
  })

  it('who shared it and who is here, this account as you, in the console’s own buttons', () => {
    const html = renderToStaticMarkup(<ConsoleRoomWelcome room={view()} username="pseudoyu" />)
    expect(html).toContain('@anvztor shared')
    expect(html).toContain('<b>main</b>')
    expect(html).toMatch(/class="cr-room-welcome-who"><span[^>]*>.*?<\/span>you</)
    expect(html).toContain('class="cd-quiet"')
  })

  it('promises nothing the page cannot do: its one step is the app, a real link', () => {
    const html = renderToStaticMarkup(<ConsoleRoomWelcome room={view()} username="pseudoyu" />)
    expect(html.match(/data-welcome-step="/g)).toHaveLength(1)
    expect(html).toContain('data-welcome-step="app"')
    expect(html).toMatch(/<a class="cd-primary" href="https:\/\/cookrew\.dev\/"/)
    expect(html).toContain('Shared with you')
    expect(html).not.toContain('SAY HELLO')
  })

  it('nothing for a Room that has ended', () => {
    expect(renderToStaticMarkup(<ConsoleRoomWelcome room={view({ state: 'ended' })} username="pseudoyu" />)).toBe('')
  })
})
