// ARTIFACTS IN A ROOM (main/room/room-artifacts.ts): an agent hands an artifact to one member by name;
// that member alone sees it and hands it back, comments are the door's username, and nothing outside
// the room's workspace is reached. The handoff tool's `to` must name a member of the room.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createArtifactBook, type ArtifactBook } from '../src/main/artifact-book'
import { createArtifactDesk } from '../src/main/artifact-desk'
import { createArtifactHandoffs, type ArtifactHandoffs } from '../src/main/artifact-handoffs'
import { runArtifactTool, toolError, type ArtifactCaller, type ArtifactHost } from '../src/main/artifact-tools'
import { createRoomArtifacts, handleArtifactRoute, type RoomArtifacts } from '../src/main/room/room-artifacts'
import http from 'node:http'
import type { RoomService } from '../src/main/room/room-service'
import { guestRouteOf, isGuestPath } from '../src/shared/room-guest-routes'

let root: string
let book: ArtifactBook
let handoffs: ArtifactHandoffs
let room: RoomArtifacts
let host: ArtifactHost
let members: readonly string[] | null
const agent: ArtifactCaller = { id: 't-room', name: 'Claude', workspaceId: 'room-ws', workspaceName: 'Room', harness: 'claude' }
const owner = { role: 'owner', username: 'anna' } as const
const mira = { role: 'guest', username: 'mira', exp: 0 } as const
const ben = { role: 'guest', username: 'ben', exp: 0 } as const
const deps = { readFile: (f: string) => readFileSync(f), now: () => 1 }

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'room-artifacts-'))
  book = createArtifactBook({ dir: path.join(root, 'a'), fileStore: path.join(root, 'f') })
  handoffs = createArtifactHandoffs({ file: path.join(root, 'h.json'), opened: () => {}, closed: () => {} })
  members = ['anna', 'mira', 'ben']
  host = {
    book, handoffs,
    readable: (_c, f) => f,
    show: (_c, record) => {
      book.setCard(record.meta.id, `card-${record.meta.id}`)
      return { cardId: `card-${record.meta.id}`, cardName: record.meta.title }
    },
    recipients: async () => members,
    person: () => 'anna',
    machine: () => 'Sandbox'
  }
  const desk = createArtifactDesk({ book, handoffs, person: () => 'anna', showVersion: () => {}, tellAgent: async () => true, agentNamed: () => null })
  room = createRoomArtifacts({ book, desk, handoffs, workspaceId: () => 'room-ws', fileOf: () => null })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

async function handTo(to: string | undefined): Promise<{ id: string; card: string }> {
  const one = await runArtifactTool(host, agent, 'artifact_publish', { title: 'Quote', content: '<p>Price: 10</p>' }, deps)
  const id = one.artifact_id as string
  await runArtifactTool(host, agent, 'handoff', { artifact_id: id, ask: 'Check the price', wait: false, ...(to ? { to } : {}) }, deps)
  return { id, card: `card-${id}` }
}

describe('the handoff tool in a room', () => {
  it('hands to a member by name, and refuses a stranger or a machine with no room', async () => {
    const { id } = await handTo('mira')
    expect(handoffs.pending()[0]).toMatchObject({ artifactId: id, to: 'mira' })
    const stranger = await runArtifactTool(host, agent, 'handoff', { artifact_id: id, ask: 'x', to: 'eve', wait: false }, deps).catch(toolError)
    expect(stranger).toMatchObject({ error: 'not_found' })
    members = null
    const noRoom = await runArtifactTool(host, agent, 'handoff', { artifact_id: id, ask: 'x', to: 'mira', wait: false }, deps).catch(toolError)
    expect(noRoom).toMatchObject({ error: 'refused' })
  })
})

describe('the room routes', () => {
  it('shows a handoff to its member only, and lets only them hand it back', async () => {
    const { card } = await handTo('mira')
    expect(room.handoffs(mira).map((h) => h.cardId)).toEqual([card])
    expect(room.handoffs(ben)).toEqual([])
    expect(room.handoffs(owner)).toEqual([])
    expect(room.handBack(card, 'done', ben).status).toBe(404)
    expect(room.handBack(card, 'done', mira)).toEqual({ status: 200, body: { ok: true } })
    expect(handoffs.pending()).toEqual([])
  })

  it('hands one card to everyone at once, and each hands back for themselves (a host seating its table)', async () => {
    const one = await runArtifactTool(host, agent, 'artifact_publish', { title: 'Table', content: '<p>Sit down</p>' }, deps)
    const id = one.artifact_id as string
    const card = `card-${id}`
    const asked = await runArtifactTool(host, agent, 'handoff', { artifact_id: id, ask: 'Take a seat', to: 'everyone', wait: false }, deps)
    expect(asked).toMatchObject({ state: 'pending', artifact_id: id })
    expect((asked.handoffs as { to: string; state: string }[]).map((h) => `${h.to} ${h.state}`)).toEqual(['anna pending', 'mira pending', 'ben pending'])
    for (const who of [owner, mira, ben]) expect(room.handoffs(who).map((h) => h.cardId)).toEqual([card])
    // Asked again (a call cut off and retried), nobody is asked twice.
    await runArtifactTool(host, agent, 'handoff', { artifact_id: id, ask: 'Take a seat', to: 'mira, ben', wait: false }, deps)
    expect(handoffs.pending()).toHaveLength(3)
    // Mira's hand back is hers alone; the others still hold it.
    expect(room.handBack(card, 'done', mira)).toEqual({ status: 200, body: { ok: true } })
    expect(room.handBack(card, 'done', mira).status).toBe(404)
    expect(handoffs.pending().map((h) => h.to)).toEqual([undefined, 'ben'])
    // The owner's own (the machine's hand back names nobody) leaves Ben's open.
    expect(handoffs.finish(card, 'declined', 'desktop')).toBe(true)
    expect(handoffs.pending().map((h) => h.to)).toEqual(['ben'])
    expect(room.handBack(card, 'done', ben).status).toBe(200)
    const after = await runArtifactTool(host, agent, 'handoff_wait', { handoff_id: (asked.handoffs as { handoff_id: string }[])[1].handoff_id }, deps)
    expect(after).toMatchObject({ state: 'returned', to: 'mira' })
    // A table's worth at most.
    members = ['anna', ...Array.from({ length: 20 }, (_v, i) => `m${i}`)]
    const many = await runArtifactTool(host, agent, 'handoff', { artifact_id: id, ask: 'x', to: 'everyone', wait: false }, deps).catch(toolError)
    expect(many).toMatchObject({ error: 'invalid' })
  })

  it('gives the owner a handoff to no one by name', async () => {
    const { card } = await handTo(undefined)
    expect(room.handoffs(owner).map((h) => h.cardId)).toEqual([card])
    expect(room.handoffs(mira)).toEqual([])
  })

  it('writes comments as the door says, and the agent reads them', async () => {
    const { id, card } = await handTo('mira')
    const said = room.comment(card, { body: 'Ten is too low', author: 'eve' }, mira)
    expect(said.status).toBe(200)
    const thread = said.body as { id: string }
    expect(room.thread(thread.id, 'posts', { body: 'Make it 12' }, ben).status).toBe(200)
    const read = await runArtifactTool(host, agent, 'feedback_list', { artifact_id: id }, deps)
    const posts = (read.threads as Array<{ posts: Array<{ author: string; body: string }> }>)[0].posts
    expect(posts.map((p) => [p.author, p.body])).toEqual([['mira', 'Ten is too low'], ['ben', 'Make it 12']])
    // A thread is resolved by who opened it, or the owner; not by another member.
    expect(room.thread(thread.id, 'status', { resolve: true }, ben).status).toBe(403)
    expect(room.thread(thread.id, 'status', { resolve: true }, mira)).toMatchObject({ status: 200, body: { status: 'resolved' } })
    expect(room.thread(thread.id, 'status', { resolve: false }, owner)).toMatchObject({ status: 200, body: { status: 'open' } })
  })

  it('reads an artifact without the sandbox path, and nothing outside the room', async () => {
    const { card } = await handTo('mira')
    const detail = room.detail(card)
    expect(detail.status).toBe(200)
    expect(JSON.stringify(detail.body)).not.toContain('file://')
    const outside = createRoomArtifacts({
      book, handoffs, workspaceId: () => 'other-ws', fileOf: () => null,
      desk: createArtifactDesk({ book, handoffs, person: () => 'anna', showVersion: () => {}, tellAgent: async () => true, agentNamed: () => null })
    })
    expect(outside.detail(card).status).toBe(404)
    expect(outside.comment(card, { body: 'x' }, mira).status).toBe(404)
  })
})

describe('the member route table', () => {
  it('takes the artifact routes and nothing beside them', () => {
    expect(guestRouteOf('GET', 'api/room/handoffs')?.name).toBe('handoffs')
    expect(guestRouteOf('POST', 'api/room/handoffs/c-1/handback')).toEqual({ name: 'handback', cardId: 'c-1' })
    expect(guestRouteOf('GET', 'api/room/artifacts/c-1/file?stream=1')?.name).toBe('artifact-file')
    expect(guestRouteOf('POST', 'api/room/artifacts/threads/a_abcdef12.tWxyz12/posts')).toEqual({ name: 'thread-post', cardId: 'a_abcdef12.tWxyz12' })
    expect(isGuestPath('POST', '/api/artifacts/card/c-1/ask')).toBe(false)
    expect(isGuestPath('POST', '/api/room/artifacts/c-1/view')).toBe(false)
    expect(isGuestPath('GET', '/api/room/artifacts/c-1/file?stream=1&x=1')).toBe(false)
    expect(isGuestPath('GET', '/api/browser/handoffs')).toBe(false)
  })
})

describe('the bytes route', () => {
  it('sends a member the shown version as bytes, never as a page, and nothing for a card outside the room', async () => {
    const { id, card } = await handTo('mira')
    const file = book.versionPath(id, 1)!
    const bytesRoom = createRoomArtifacts({
      book, handoffs, workspaceId: () => 'room-ws',
      desk: createArtifactDesk({ book, handoffs, person: () => 'anna', showVersion: () => {}, tellAgent: async () => true, agentNamed: () => null }),
      fileOf: () => ({ kind: 'file', name: 'quote.html', mime: 'text/html; charset=utf-8', path: file, size: readFileSync(file).length, mtimeMs: 0, stored: null })
    })
    const service = { seen: () => {}, stateKnown: async () => ({ state: 'open' }) } as unknown as RoomService
    const server = http.createServer((request, response) => {
      void handleArtifactRoute(request, response, new URL(request.url ?? '/', 'http://x'), { room: service, artifacts: bytesRoom, caller: async () => mira })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    try {
      const got = await fetch(`http://127.0.0.1:${port}/api/room/artifacts/${card}/file?stream=1`)
      expect(got.status).toBe(200)
      expect(got.headers.get('content-type')).toBe('application/octet-stream')
      expect(await got.text()).toBe('<p>Price: 10</p>')
      expect((await fetch(`http://127.0.0.1:${port}/api/room/artifacts/card-elsewhere/file?stream=1`)).status).toBe(404)
    } finally {
      server.close()
    }
  })
})
