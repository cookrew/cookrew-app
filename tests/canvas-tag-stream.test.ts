// A STREAM THAT COMES BACK IS NOT SENT THE DOCUMENT ITS CLIENT HOLDS (main/canvas-tag.ts). The real
// store and the real routes on a real port; the bytes of the `workspace` frames are counted.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import { WorkspaceStore } from '../src/main/store'
import { noteTag } from '../src/main/canvas-light'
import type { CanvasNode, WorkspaceState } from '../src/shared/model'

let base: string
let store: WorkspaceStore
let server: http.Server
let port: number
let deps: { store: WorkspaceStore }

const note = (id: string, content: string): CanvasNode =>
  ({ id, kind: 'note', name: id, position: { x: 0, y: 0 }, size: { width: 10, height: 10 }, content }) as unknown as CanvasNode

beforeEach(async () => {
  base = mkdtempSync(path.join(tmpdir(), 'canvas-tag-'))
  store = new WorkspaceStore(base)
  store.addNode(note('n1', 'x'.repeat(20_000)))
  store.addNode(note('n2', 'short'))
  deps = {
    store,
    turns: Object.assign(new EventEmitter(), { list: () => [] }),
    ops: { listWorkspaces: () => store.list(), gitInfo: async () => ({ repo: false }) }
  } as never
  server = http.createServer((request, response) => void handleMobileApi(request, response, new URL(request.url ?? '/', 'http://localhost'), deps as unknown as MobileApiDeps))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})
afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  store.flush()
  await store.noteFilesSettled() // a note's file is written behind its change: wait, or it lands in a folder that is gone
  rmSync(base, { recursive: true, force: true })
})

const read = async (query = ''): Promise<WorkspaceState & { tag?: string }> => (await fetch(`http://127.0.0.1:${port}/api/workspace${query}`)).json() as never

/** The documents a stream brings: what it opens with, once its `workspaces` frame has passed, and later. */
async function stream(query = '') {
  const docs: Array<WorkspaceState & { tag?: string }> = []
  const names: string[] = []
  let bytes = 0
  let opened = false
  let text = ''
  const answer = await new Promise<http.IncomingMessage>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: `/api/events${query}` }, resolve).on('error', reject)
  })
  answer.on('error', () => undefined)
  answer.on('data', (chunk: Buffer) => {
    text += chunk.toString()
    for (let end = text.indexOf('\n\n'); end >= 0; end = text.indexOf('\n\n')) {
      const frame = text.slice(0, end)
      text = text.slice(end + 2)
      const said = /^event: (\S+)\ndata: ([\s\S]*)$/.exec(frame)
      if (said) names.push(said[1])
      if (said?.[1] === 'workspace') {
        docs.push(JSON.parse(said[2]))
        bytes += frame.length
      }
      if (said?.[1] === 'workspaces') opened = true
    }
  })
  const until = async (what: () => boolean): Promise<void> => {
    for (let i = 0; i < 400 && !what(); i += 1) await new Promise((r) => setTimeout(r, 5))
    expect(what()).toBe(true)
  }
  await until(() => opened)
  return { docs, names, bytes: () => bytes, until, close: () => answer.destroy() }
}

describe('a client that keeps the document', () => {
  it('dialled again with nothing changed it is sent none; with one change it is sent the document', async () => {
    const held = (await read('?canvas=1')).tag
    expect(held).toMatch(/^[\w-]{22}$/)
    const same = await stream(`?canvas=1&have=${held}`)
    expect([same.docs.length, same.bytes()]).toEqual([0, 0])
    store.updateNodeUnsafe('n2', { content: 'changed' } as Partial<CanvasNode>)
    await same.until(() => same.docs.length === 1)
    const next = same.docs[0]
    expect(next.tag).not.toBe(held)
    expect(next.nodes.map((n) => n.id)).toEqual(['n1', 'n2'])
    same.close()

    // By the stream's own tag, and by the older one.
    const again = await stream(`?canvas=1&have=${next.tag}`)
    expect(again.docs).toHaveLength(0)
    again.close()
    const behind = await stream(`?canvas=1&have=${held}`)
    expect(behind.docs).toEqual([next])
    behind.close()
  })

  it('after the daemon was started again the same document has the same tag, and is not sent', async () => {
    store.updateNodeUnsafe('n2', { content: 'é \u2028 "', customName: undefined, orch: null } as unknown as Partial<CanvasNode>)
    const { tag } = await read('?canvas=1')
    store.flush()
    const first = store
    store = new WorkspaceStore(base)
    deps.store = store
    expect(store.focusedState).not.toBe(first.focusedState)
    const back = await stream(`?canvas=1&have=${tag}`)
    expect(back.docs).toHaveLength(0)
    back.close()
  })

  it('a change that writes what was there is no other document', async () => {
    const { tag } = await read('?canvas=1')
    store.updateNodeUnsafe('n2', { content: 'short' } as Partial<CanvasNode>)
    expect((await read('?canvas=1')).tag).toBe(tag)
  })

  it('a tag that is not this document\'s is no tag it knows', async () => {
    const { tag } = await read('?canvas=1')
    for (const have of ['', 'x', `${tag}0`, tag?.slice(1)]) {
      const one = await stream(`?canvas=1&have=${have}`)
      expect(one.docs, have).toHaveLength(1)
      one.close()
    }
    store.switchWorkspace(store.createWorkspace('Other', base).id)
    const elsewhere = await stream(`?canvas=1&have=${tag}`)
    expect(elsewhere.docs).toHaveLength(1)
    elsewhere.close()
  })
})

describe('a switch', () => {
  it.each(['', '?canvas=1'])('is still the canvas light and then whole (%s); only the whole one has a tag', async (query) => {
    const here = store.list().activeId
    store.switchWorkspace(store.createWorkspace('Other', base).id)
    const one = await stream(query)
    store.switchWorkspace(here)
    await one.until(() => one.docs.length === 3)
    const [, light, whole] = one.docs
    expect(light.nodes[0]).toMatchObject({ id: 'n1', contentBytes: 20_000 })
    expect(light).not.toHaveProperty('tag')
    expect((whole.nodes[0] as unknown as { content: string }).content).toHaveLength(20_000)
    expect(whole.tag).toBe(query === '' ? undefined : (await read('?canvas=1')).tag)
    one.close()
  })
})

describe('a client from before this', () => {
  it('is sent the whole document at every dial, and no tag, whatever it says it has', async () => {
    const { tag } = await read('?canvas=1')
    expect(await read()).not.toHaveProperty('tag')
    for (const query of ['', `?have=${tag}`]) {
      const one = await stream(query)
      expect(one.docs).toHaveLength(1)
      expect(one.docs[0]).not.toHaveProperty('tag')
      expect(one.bytes()).toBeGreaterThan(20_000)
      one.close()
    }
  })
})

// THE NOTES COME BEHIND (main/canvas-light.ts): a client that asks is sent every document light.
describe('a client that reads its notes behind the document', () => {
  const LIGHT = '?canvas=1&notes=later'
  type Sent = { id: string; content: string; contentBytes?: number; contentTag?: string }
  const notesOf = (doc: WorkspaceState): Sent[] => doc.nodes as unknown as Sent[]
  const bodies = async (asked: string): Promise<Record<string, { tag: string; content: string }>> =>
    ((await (await fetch(`http://127.0.0.1:${port}/api/workspace?bodies=${asked}`)).json()) as { bodies: never }).bodies

  it('reads a document whose long notes are their head, under the whole document\'s tag', async () => {
    const light = await read(LIGHT)
    const [long, short] = notesOf(light)
    expect(long).toMatchObject({ id: 'n1', contentBytes: 20_000, contentTag: noteTag('x'.repeat(20_000)) })
    expect(long.content).toHaveLength(512)
    expect(short).toMatchObject({ id: 'n2', content: 'short' })
    expect(short).not.toHaveProperty('contentTag')
    expect(light.tag).toBe((await read('?canvas=1')).tag)
    expect(JSON.stringify(light).length).toBeLessThan(2_000)
  })

  it('is sent every frame light, one for a switch too, and told when the opening is out', async () => {
    const here = store.list().activeId
    const one = await stream(LIGHT)
    await one.until(() => one.names.includes('opened'))
    expect(one.names.indexOf('opened')).toBeGreaterThan(one.names.indexOf('workspaces'))
    expect(notesOf(one.docs[0])[0].content).toHaveLength(512)
    store.updateNodeUnsafe('n2', { content: 'changed' } as Partial<CanvasNode>)
    await one.until(() => one.docs.length === 2)
    expect(notesOf(one.docs[1])[0]).toMatchObject({ contentBytes: 20_000, contentTag: notesOf(one.docs[0])[0].contentTag })
    store.switchWorkspace(store.createWorkspace('Other', base).id)
    store.switchWorkspace(here)
    await one.until(() => one.docs.length === 4)
    await new Promise((r) => setTimeout(r, 50))
    expect(one.docs).toHaveLength(4) // the other workspace, then this one: no whole frame behind either
    expect(notesOf(one.docs[3])[0].content).toHaveLength(512)
    expect(one.docs[3].tag).toBe((await read('?canvas=1')).tag)
    expect(one.bytes()).toBeLessThan(8_000)
    one.close()
    // Holding the document, it is sent none when it comes back, as before.
    const back = await stream(`${LIGHT}&have=${one.docs[3].tag}`)
    expect(back.docs).toHaveLength(0)
    back.close()
  })

  it('reads the bodies left out in one read: all, or those named, and only of long notes', async () => {
    const whole = 'x'.repeat(20_000)
    expect(await bodies('all')).toEqual({ n1: { tag: noteTag(whole), content: whole } })
    expect(await bodies('n1,nobody')).toEqual({ n1: { tag: noteTag(whole), content: whole } })
    expect(await bodies('n2')).toEqual({})
    store.updateNodeUnsafe('n1', { content: `${whole}!` } as Partial<CanvasNode>)
    expect((await bodies('n1')).n1.tag).toBe(noteTag(`${whole}!`))
    expect(notesOf(await read(LIGHT))[0].contentTag).toBe(noteTag(`${whole}!`))
  })

  it('tags a body by its words in UTF-8, as the app does (native/app/note_bodies_test.go)', () => {
    expect(noteTag('é \u2028 "x 你好 🔒 slot')).toBe('_KfksqFHYVRmLRT3')
    expect(noteTag('x'.repeat(20_000))).toBe('Qui8lrjuyMTl1QNI')
  })

  it('answers a client that did not ask as it always did', async () => {
    for (const query of ['', '?canvas=1', '?notes=later']) {
      const [long] = notesOf(await read(query))
      expect(long.content, query).toHaveLength(20_000)
      expect(long, query).not.toHaveProperty('contentTag')
      const one = await stream(query)
      expect(one.names, query).not.toContain('opened')
      one.close()
    }
  })
})
