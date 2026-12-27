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
  rmSync(base, { recursive: true, force: true })
})

const read = async (query = ''): Promise<WorkspaceState & { tag?: string }> => (await fetch(`http://127.0.0.1:${port}/api/workspace${query}`)).json() as never

/** The documents a stream brings: what it opens with, once its `workspaces` frame has passed, and later. */
async function stream(query = '') {
  const docs: Array<WorkspaceState & { tag?: string }> = []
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
  return { docs, bytes: () => bytes, until, close: () => answer.destroy() }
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
