import { createElement, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { InvitePageView, type InvitePageViewProps } from '../src/renderer/src/console/ConsoleInvite'
import { INVITE_WORDS, acceptInvite, createInviteFlow, lookupInvite, type InviteCall, type InviteFlowDeps, type InviteState } from '../src/renderer/src/console/console-invite'
import { INVITE_TOKEN_KEY, heldInviteToken, inviteTokenHold, inviteTokenOf, takeInviteToken } from '../src/renderer/src/console/console-invite-token'
import { consoleRoutePath, parseConsoleRoute } from '../src/renderer/src/console/console-route'
import { decideView, type NavigatorInput } from '../src/renderer/src/console/console-navigator'
import type { Answer, KeyValue } from '../src/renderer/src/console/console-session'

/**
 * THE CONSOLE'S JOIN PAGE (step 4, docs/room-ux/panel-join.html): someone opens
 * <console>/invite#<token>. The token comes off the address at once and waits in
 * this tab (never a query, never the route); signed out, the page asks for a
 * sign-in that comes back to /invite; signed in, it says which room the link
 * opens and joins it, then goes to the room's sandbox as the console goes to a
 * machine. A link that is over says so in the design's words.
 */

const TOKEN = '5d1fabcdefghijklmnopqrstuvwxyzABCDEFGHIJ7c'
const SANDBOX = '11111111-2222-4333-8444-555555555555'
const NOW = 1_800_000_000_000
const PREVIEW = { room: { id: 'room_1', account: 'anvztor', workspace: 'main', owner: 'anvztor' }, expiresAt: NOW + 21 * 3_600_000 }
const ROOM = { id: 'room_1', deviceId: SANDBOX, account: 'anvztor', workspace: 'main', owner: 'anvztor', members: [{ username: 'anvztor', role: 'owner' }, { username: 'mira', role: 'member' }], state: 'open', createdAt: 1, endsAt: 2e12, lastMessageAt: 0 }

const memory = (seed: Record<string, string> = {}): KeyValue & { held: Map<string, string> } => {
  const held = new Map(Object.entries(seed))
  return { held, getItem: (k) => held.get(k) ?? null, setItem: (k, v) => void held.set(k, v), removeItem: (k) => void held.delete(k) }
}

/** A registry that answers each call in turn, and what it was asked. */
function scripted(...answers: Answer[]): InviteCall & { asked: { method: string; path: string; body: unknown }[] } {
  const asked: { method: string; path: string; body: unknown }[] = []
  let at = 0
  const call = (async (method: string, p: string, body?: unknown) => {
    asked.push({ method, path: p, body })
    return answers[Math.min(at++, answers.length - 1)]
  }) as InviteCall & { asked: typeof asked }
  call.asked = asked
  return call
}

function flowWith(call: InviteCall, over: Partial<InviteFlowDeps> = {}): { flow: ReturnType<typeof createInviteFlow>; store: ReturnType<typeof memory>; open: ReturnType<typeof vi.fn> } {
  const store = memory({ [INVITE_TOKEN_KEY]: TOKEN })
  const hold = inviteTokenHold(store)
  const open = vi.fn()
  const flow = createInviteFlow({ token: hold.token, forget: hold.forget, signedIn: () => true, call, open, ...over })
  return { flow, store, open }
}

describe('the token comes off the address, from its fragment, never its query', () => {
  it('reads /invite#<token> and /invite/<token>', () => {
    expect(inviteTokenOf('/invite', `#${TOKEN}`)).toBe(TOKEN)
    expect(inviteTokenOf(`/invite/${TOKEN}`, '')).toBe(TOKEN)
  })

  it('a query is not where a token is read from', () => {
    expect(inviteTokenOf('/invite', '')).toBeNull()
    expect(inviteTokenOf('/invite', '#short')).toBeNull()
    expect(inviteTokenOf('/invite', `#token=${TOKEN}`)).toBeNull()
    const pending = memory({ [INVITE_TOKEN_KEY]: TOKEN })
    expect(takeInviteToken({ pathname: '/invite', hash: '', search: `?token=${TOKEN}`, pending })).toBeNull()
    expect(pending.held.size).toBe(0)
  })

  it('is kept for this tab, so it survives the trip to the sign-in page', () => {
    const pending = memory()
    expect(takeInviteToken({ pathname: '/invite', hash: `#${TOKEN}`, search: '', pending })).toBe(TOKEN)
    expect(heldInviteToken(pending)).toBe(TOKEN)
    expect(takeInviteToken({ pathname: '/invite', hash: '', search: '', pending })).toBe(TOKEN)
    inviteTokenHold(pending).forget()
    expect(heldInviteToken(pending)).toBeNull()
  })

  it('the route never carries it: /invite, whatever followed', () => {
    expect(parseConsoleRoute('/invite')).toEqual({ kind: 'invite' })
    expect(parseConsoleRoute(`/invite/${TOKEN}`)).toEqual({ kind: 'invite' })
    expect(consoleRoutePath(parseConsoleRoute(`/invite/${TOKEN}`))).toBe('/invite')
    expect(parseConsoleRoute('/invite/a/b')).toEqual({ kind: 'devices' })
  })

  it('the wiring keeps it and rewrites the address before the fragment is cleared, and never logs it', () => {
    const wiring = readFileSync(path.join(__dirname, '../src/renderer/src/console/console-wiring.ts'), 'utf8')
    const taken = wiring.indexOf('takeInviteToken(')
    expect(taken).toBeGreaterThan(0)
    expect(wiring.indexOf("replaceState(win.history.state, '', '/invite')")).toBeGreaterThan(taken)
    expect(taken).toBeLessThan(wiring.indexOf('takeHandedCode({'))
    for (const file of ['console-invite.ts', 'console-invite-token.ts', 'ConsoleInvite.tsx']) {
      expect(readFileSync(path.join(__dirname, '../src/renderer/src/console', file), 'utf8'), file).not.toMatch(/console\.(log|info|warn|error|debug)/)
    }
  })
})

describe('the navigator', () => {
  const input = (over: Partial<NavigatorInput>): NavigatorInput => ({
    session: { status: 'signed-in', username: 'mira' },
    gate: 'closed',
    route: { kind: 'invite' },
    devices: { status: 'ready', machines: [], error: null },
    entered: null,
    door: null,
    ...over
  })

  it('shows the Join page signed in or out, and leaves any machine in scope', () => {
    expect(decideView(input({})).view).toEqual({ kind: 'invite' })
    expect(decideView(input({ session: { status: 'signed-out' } })).view).toEqual({ kind: 'invite' })
    expect(decideView(input({ entered: SANDBOX })).act).toEqual({ kind: 'leave' })
    expect(decideView(input({ session: { status: 'starting' } })).view).toEqual({ kind: 'starting' })
  })
})

describe('the registry, asked with the page’s session', () => {
  it('looks up by GET and accepts by POST { accept: true }, the token a path segment only', async () => {
    const call = scripted({ status: 200, body: PREVIEW }, { status: 200, body: ROOM })
    expect(await lookupInvite(call, TOKEN)).toEqual({ kind: 'preview', preview: PREVIEW })
    expect(await acceptInvite(call, TOKEN)).toEqual({ kind: 'joined', room: ROOM })
    expect(call.asked).toEqual([
      { method: 'GET', path: `/v2/room-invites/${TOKEN}`, body: undefined },
      { method: 'POST', path: `/v2/room-invites/${TOKEN}`, body: { accept: true } }
    ])
  })

  it.each([
    [410, { kind: 'expired' }],
    [409, { kind: 'ended' }],
    [404, { kind: 'unknown' }],
    [401, { kind: 'signed-out' }],
    [429, { kind: 'failed', message: INVITE_WORDS.limited }],
    [0, { kind: 'failed', message: INVITE_WORDS.offline }]
  ])('a lookup answered %s is %j', async (status, expected) => {
    expect(await lookupInvite(scripted({ status, body: { error: 'x' } }), TOKEN)).toEqual(expected)
  })

  it('does not network with malformed tokens', async () => {
    const call = scripted({ status: 200, body: PREVIEW })
    expect(await lookupInvite(call, '?token=secret')).toEqual({ kind: 'unknown' })
    expect(await acceptInvite(call, '../')).toEqual({ kind: 'unknown' })
    expect(call.asked).toHaveLength(0)
  })

  it('an accept refused says why in words', async () => {
    expect(await acceptInvite(scripted({ status: 400, body: { error: 'guest_full' } }), TOKEN)).toEqual({ kind: 'failed', message: INVITE_WORDS.full })
    expect(await acceptInvite(scripted({ status: 400, body: { error: 'guest_full', usernames: ['mira'] } }), TOKEN)).toEqual({ kind: 'failed', message: INVITE_WORDS.tooManyRooms })
    expect(await acceptInvite(scripted({ status: 403, body: { error: 'sandbox_device' } }), TOKEN)).toEqual({ kind: 'failed', message: INVITE_WORDS.sandbox })
    expect(await acceptInvite(scripted({ status: 200, body: { id: 'x' } }), TOKEN)).toEqual({ kind: 'failed', message: INVITE_WORDS.generic })
  })
})

describe('the flow', () => {
  it('signed out: asks nothing, and the page offers a sign-in', async () => {
    const call = scripted({ status: 200, body: PREVIEW })
    const { flow } = flowWith(call, { signedIn: () => false })
    await flow.load()
    expect(flow.get()).toEqual({ kind: 'signed-out' })
    expect(call.asked).toEqual([])
  })

  it('no token in this tab: the generic sentence', async () => {
    const call = scripted({ status: 200, body: PREVIEW })
    const { flow } = flowWith(call, { token: () => null })
    await flow.load()
    expect(flow.get()).toEqual({ kind: 'unknown' })
    expect(call.asked).toEqual([])
  })

  it('preview → JOIN → the room’s sandbox opens, and the token is let go', async () => {
    const { flow, store, open } = flowWith(scripted({ status: 200, body: PREVIEW }, { status: 200, body: ROOM }))
    await flow.load()
    expect(flow.get()).toMatchObject({ kind: 'preview', preview: PREVIEW, joining: false })
    const joining = flow.join()
    expect(flow.get()).toMatchObject({ kind: 'preview', joining: true })
    await joining
    expect(flow.get()).toEqual({ kind: 'joined', room: ROOM })
    expect(open).toHaveBeenCalledWith(ROOM)
    expect(store.held.has(INVITE_TOKEN_KEY)).toBe(false)
  })

  it('already a member: OPEN accepts (idempotent) to learn the sandbox, and opens it', async () => {
    const { flow, open } = flowWith(scripted({ status: 200, body: { ...PREVIEW, alreadyMember: true } }, { status: 200, body: ROOM }))
    await flow.load()
    expect(flow.get().kind).toBe('already')
    await flow.join()
    expect(open).toHaveBeenCalledWith(ROOM)
  })

  it.each([
    [410, 'expired'],
    [409, 'ended'],
    [404, 'unknown']
  ])('a link answered %s is %s, and the token is let go', async (status, kind) => {
    const { flow, store } = flowWith(scripted({ status, body: { error: 'x' } }))
    await flow.load()
    expect(flow.get()).toEqual({ kind })
    expect(store.held.has(INVITE_TOKEN_KEY)).toBe(false)
  })

  it('a join refused for a reason of its own keeps the room on screen, with the reason', async () => {
    const { flow, open, store } = flowWith(scripted({ status: 200, body: PREVIEW }, { status: 429, body: { error: 'rate_limited' } }))
    await flow.load()
    await flow.join()
    expect(flow.get()).toMatchObject({ kind: 'preview', joining: false, line: INVITE_WORDS.limited })
    expect(open).not.toHaveBeenCalled()
    expect(store.held.get(INVITE_TOKEN_KEY)).toBe(TOKEN)
  })

  it('a link that ran out between the preview and the press says so', async () => {
    const { flow } = flowWith(scripted({ status: 200, body: PREVIEW }, { status: 410, body: { error: 'invite_expired' } }))
    await flow.load()
    await flow.join()
    expect(flow.get()).toEqual({ kind: 'expired' })
  })
})

const textOf = (node: ReactNode): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) {
    if (typeof node.type === 'function') return textOf((node.type as (p: unknown) => ReactNode)(node.props))
    return textOf((node.props as { children?: ReactNode }).children)
  }
  return ''
}

/** Press the button whose text is `label`, anywhere in the page (its parts are plain functions). */
function press(node: ReactNode, label: string): boolean {
  if (Array.isArray(node)) return node.some((one) => press(one, label))
  if (!isValidElement(node)) return false
  if (typeof node.type === 'function') return press((node.type as (p: unknown) => ReactNode)(node.props), label)
  const props = node.props as { children?: ReactNode; onClick?: () => void }
  if (node.type === 'button' && textOf(node).trim() === label) {
    props.onClick?.()
    return true
  }
  return press(props.children, label)
}

describe('the page, drawn', () => {
  const page = (state: InviteState, over: Partial<InvitePageViewProps> = {}): InvitePageViewProps => ({
    state,
    username: 'mira',
    now: NOW,
    signInLine: null,
    onJoin: vi.fn(),
    onSignIn: vi.fn(),
    onCreateAccount: vi.fn(),
    signingIn: false,
    onRetry: vi.fn(),
    onMachines: vi.fn(),
    ...over
  })
  const html = (props: InvitePageViewProps): string => renderToStaticMarkup(createElement(InvitePageView, props))

  it('preview: who invited, which room, how long the link has, and JOIN', () => {
    const props = page({ kind: 'preview', preview: PREVIEW, joining: false, line: null })
    const out = html(props)
    expect(out).toContain('cd-page cd-signin')
    expect(out).toContain('@anvztor invited you to a room.')
    expect(out).toContain('<b>main</b>')
    expect(out).toContain('cd-path">ROOM')
    expect(out).toContain('Shared by @anvztor · ends in 21 h')
    expect(press(InvitePageView(props), 'Join')).toBe(true)
    expect(props.onJoin).toHaveBeenCalled()
  })

  it('joining: the button waits', () => {
    expect(html(page({ kind: 'preview', preview: PREVIEW, joining: true, line: null }))).toMatch(/<button[^>]*disabled=""[^>]*>Joining…/)
  })

  it('signed out: SIGN IN, and a new person creates an account and comes back here', () => {
    const props = page({ kind: 'signed-out' }, { username: null })
    const out = html(props)
    expect(out).toContain(INVITE_WORDS.signInWhy)
    expect(out).toContain('New here?')
    expect(out).toContain('Create an account')
    expect(out).toContain('you come back to this page.')
    expect(press(InvitePageView(props), 'Sign in')).toBe(true)
    expect(press(InvitePageView(props), 'Create an account')).toBe(true)
    expect(props.onSignIn).toHaveBeenCalledOnce()
    expect(props.onCreateAccount).toHaveBeenCalledOnce()
  })

  it('already a member: OPEN', () => {
    const props = page({ kind: 'already', preview: { ...PREVIEW, alreadyMember: true }, joining: false, line: null })
    expect(html(props)).toContain(INVITE_WORDS.already)
    expect(press(InvitePageView(props), 'Open')).toBe(true)
    expect(props.onJoin).toHaveBeenCalled()
  })

  it.each([
    ['expired', 'This invite has expired. Ask the owner for a new one.'],
    ['ended', 'This sandbox has ended.'],
    ['unknown', INVITE_WORDS.unknown]
  ] as const)('%s: its sentence, and the way to this account’s machines', (kind, sentence) => {
    const props = page({ kind })
    expect(html(props)).toContain(sentence)
    expect(press(InvitePageView(props), 'Your machines')).toBe(true)
    expect(props.onMachines).toHaveBeenCalled()
    expect(html(page({ kind }, { username: null }))).not.toContain('Your machines')
  })

  it('failed: its words, and Try again', () => {
    const props = page({ kind: 'failed', message: INVITE_WORDS.offline })
    expect(html(props)).toContain(INVITE_WORDS.offline)
    expect(press(InvitePageView(props), 'Try again')).toBe(true)
    expect(props.onRetry).toHaveBeenCalled()
  })

  it('loading and joined say so', () => {
    expect(html(page({ kind: 'loading' }))).toContain('aria-busy="true"')
    expect(html(page({ kind: 'joined', room: ROOM as never }))).toContain('You are in. Opening main…')
  })
})
