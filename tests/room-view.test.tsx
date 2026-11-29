import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { RoomMessageRow, RoomView } from '../src/renderer/src/room/RoomView'
import { SharedWithMeView } from '../src/renderer/src/room/SharedWithMe'
import { guestsProblem } from '../src/renderer/src/room/SandboxRoomControls'
import { guestTransport, initialsOf, mergeMessages, ownerTransport, readOf, ROOM_COPY, type RoomApi } from '../src/renderer/src/room/room-transport'
import type { RoomMessage } from '../src/shared/room'

/**
 * THE ROOM VIEW (S6), one for the owner and the guests: text only, author
 * chips, the agent styled apart, and two ways in.
 */

const SANDBOX = '11111111-2222-4333-8444-555555555555'
const msg = (id: number, text: string, role: RoomMessage['author']['role'] = 'guest', username = 'mira'): RoomMessage => ({ id, at: 1_780_000_000_000, author: { username, role }, text })

describe('a message, drawn', () => {
  it('is text: markup in it is shown, never made', () => {
    const html = renderToStaticMarkup(createElement(RoomMessageRow, { message: msg(1, '<img src=x onerror=alert(1)> [link](javascript:alert(1)) **bold**') }))
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<a ')
    expect(html).not.toContain('<strong')
    expect(html).toContain('[link](javascript:alert(1))')
  })

  it('says who, with initials and the username, and marks the agent apart', () => {
    const html = renderToStaticMarkup(createElement(RoomMessageRow, { message: msg(2, 'done', 'agent', 'agent') }))
    expect(html).toContain('data-role="agent"')
    expect(html).toContain('@agent')
    expect(html).toContain('>AG<')
    expect(initialsOf('drej')).toBe('DR')
    expect(initialsOf('@x')).toBe('X')
  })

  it('a room opens with the hint, the notice and both tabs', () => {
    const transport = ownerTransport({}, SANDBOX)
    const html = renderToStaticMarkup(createElement(RoomView, { title: 'Lab', transport, onClose: () => undefined }))
    expect(html).toContain('@agent to ask the agent')
    expect(html).toContain('visible to the room’s members')
    expect(html).toContain('>Chat<')
    expect(html).toContain('>Diff<')
  })
})

describe('the rooms shared with me', () => {
  it('lists each with whose it is, and draws nothing when there are none', () => {
    const html = renderToStaticMarkup(createElement(SharedWithMeView, { rooms: [{ owner: 'drej', deviceId: SANDBOX, name: 'Lab', online: false }], api: {} }))
    expect(html).toContain('Shared with me')
    expect(html).toContain('@drej’s')
    expect(html).toContain('offline')
    expect(html).toContain('Open room')
    expect(renderToStaticMarkup(createElement(SharedWithMeView, { rooms: [], api: {} }))).toBe('')
  })
})

describe('the room’s two ways in', () => {
  it('reads statuses as a person needs them', () => {
    const parse = (body: unknown): unknown => body
    expect(readOf({ status: 401, body: null }, parse)).toEqual({ ok: false, why: ROOM_COPY.gone, gone: true })
    expect(readOf({ status: 403, body: null }, parse)).toMatchObject({ gone: true })
    expect(readOf({ status: 404, body: null }, parse)).toEqual({ ok: false, why: ROOM_COPY.missing, gone: true })
    expect(readOf(null, parse)).toMatchObject({ ok: false, gone: false, why: ROOM_COPY.unreachable })
    expect(readOf({ status: 413, body: { error: 'Too long.' } }, parse)).toMatchObject({ why: 'Too long.' })
    expect(readOf({ status: 200, body: { a: 1 } }, parse)).toEqual({ ok: true, value: { a: 1 } })
  })

  it('merges a page and a pushed message by id', () => {
    expect(mergeMessages([msg(1, 'a'), msg(3, 'c')], [msg(2, 'b'), msg(3, 'c')]).map((m) => m.id)).toEqual([1, 2, 3])
  })

  it('the owner asks through the machine call path, and polls for what is new', async () => {
    vi.useFakeTimers()
    try {
      const calls: string[] = []
      const api: RoomApi = {
        callMachine: async (machineId, method, route) => {
          calls.push(`${machineId} ${method} ${route}`)
          return { status: 200, body: { messages: route.endsWith('after=0') ? [msg(1, 'hi')] : [] } }
        }
      }
      const seen: number[] = []
      const stop = ownerTransport(api, SANDBOX, 1000).watch(0, (more) => seen.push(...more.map((m) => m.id)), () => undefined)
      await vi.advanceTimersByTimeAsync(1000)
      await vi.advanceTimersByTimeAsync(1000)
      stop()
      expect(seen).toEqual([1])
      expect(calls).toEqual([`${SANDBOX} GET api/room/messages?after=0`, `${SANDBOX} GET api/room/messages?after=1`])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a guest is pushed its room’s messages only, and told when it is over', () => {
    const held: { listener: ((event: unknown) => void) | null } = { listener: null }
    const watched: string[] = []
    const api: RoomApi = {
      onRoomEvent: (cb) => {
        held.listener = cb
        return () => undefined
      },
      roomWatch: async (owner, deviceId, after) => {
        watched.push(`${owner} ${deviceId} ${after}`)
        return true
      },
      roomUnwatch: async () => true
    }
    const seen: number[] = []
    const gone: string[] = []
    const stop = guestTransport(api, 'drej', SANDBOX).watch(4, (more) => seen.push(...more.map((m) => m.id)), (why) => gone.push(why))
    held.listener?.({ owner: 'other', deviceId: SANDBOX, messages: [msg(9, 'x')] })
    held.listener?.({ owner: 'drej', deviceId: SANDBOX, messages: [msg(5, 'y')] })
    held.listener?.({ owner: 'drej', deviceId: SANDBOX, ended: 403 })
    stop()
    expect(watched).toEqual([`drej ${SANDBOX} 4`])
    expect(seen).toEqual([5])
    expect(gone).toEqual([ROOM_COPY.gone])
  })
})

describe('the owner’s guest list', () => {
  it('names the usernames nobody holds', () => {
    expect(guestsProblem({ ok: false, error: 'unknown_user', unknown: ['zed', 'qa'] })).toBe('Nobody on cookrew.dev is called @zed, @qa.')
    expect(guestsProblem({ ok: false, error: 'guest_full' })).toMatch(/as many guests/)
    expect(guestsProblem({ ok: false, error: 'x', message: 'Said by the registry.' })).toBe('Said by the registry.')
  })
})
