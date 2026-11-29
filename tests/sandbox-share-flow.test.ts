import { randomBytes } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { remoteMachineCall, type RemoteMachineAnswer } from '../src/shared/remote-machine-calls'
import { SHARE_PART_BYTES } from '../src/shared/sandbox-share'
import { withRecord, type ShareRecord, type ShareRecords } from '../src/main/sandbox-share/records'
import { handleShareRoutes, NOT_A_SANDBOX } from '../src/main/sandbox-share/routes'
import { createShareSender } from '../src/main/sandbox-share/sender'
import { createShareSink, type ShareSink } from '../src/main/sandbox-share/sink'
import { createShareUploads } from '../src/main/sandbox-share/uploads'
import { cleanup, lines, repoWith, tempDir } from './support/share-git'

/**
 * SHARE INTO A SANDBOX AND BACK, END TO END: the owner's sender, the machine
 * call's allow-list, the sandbox's sink, real git on both sides.
 */

const DEVICE = '0f8c7b1e-1234-4abc-9def-0123456789ab'
const made: string[] = []
afterEach(() => cleanup(...made.splice(0)))
const track = (dir: string): string => {
  made.push(dir)
  return dir
}

function memoryRecords(): ShareRecords & { rows: () => readonly ShareRecord[] } {
  let rows: readonly ShareRecord[] = []
  return { list: () => rows, put: (record) => void (rows = withRecord(rows, record)), rows: () => rows }
}

interface World {
  sink: ShareSink
  root: string
  workspaces: { id: string; name: string; dir: string }[]
  cards: { id: string; name: string; cwd: string; prompt?: string }[]
}

function sandboxWorld(): World {
  const root = track(tempDir('sandbox-root'))
  const world: World = { sink: null as unknown as ShareSink, root, workspaces: [], cards: [] }
  world.sink = createShareSink({
    root,
    uploads: createShareUploads(() => Date.now()),
    workspaces: () => world.workspaces,
    createWorkspace: (name, dir) => {
      if (world.workspaces.some((w) => w.name === name)) throw new Error('taken')
      const ws = { id: `ws-${world.workspaces.length + 1}`, name, dir }
      world.workspaces = [...world.workspaces, ws]
      return ws
    },
    cards: () => world.cards,
    createCard: (card) => {
      const one = { id: `card-${world.cards.length + 1}`, ...card }
      world.cards = [...world.cards, one]
      return one
    }
  })
  return world
}

/** The machine call, as main makes it: the allow-list first, then the sandbox's routes. */
function callInto(world: World, seen: string[]): (deviceId: string, method: 'GET' | 'POST', route: string, body?: Record<string, unknown>) => Promise<RemoteMachineAnswer> {
  return async (_deviceId, method, route, body) => {
    const call = remoteMachineCall(method, route)
    if (call === null) return { status: 0, body: null }
    if (body && JSON.stringify(body).length > (call.bodyMax ?? 64 * 1024)) return { status: 0, body: null }
    seen.push(`${method} ${route.replace(/share\/[A-Za-z0-9_-]{22}\//, 'share/<id>/')}`)
    const [, , key, what] = route.split('/')
    const answer = what === 'part' ? world.sink.part(key as string, body) : what === 'done' ? await world.sink.done(key as string, body) : await world.sink.patch(key as string)
    return { status: answer.status, body: JSON.parse(JSON.stringify(answer.body)) as unknown }
  }
}

// Its sandbox half runs on a sandbox device, which is Linux (the template is Ubuntu); the owner's half is
// tested on every platform by sandbox-share-archive.test.ts and the sender's own tests.
describe.skipIf(process.platform === 'win32')('share into a sandbox and back', () => {
  it('sends the workspace in parts, makes the workspace and a card with the task, brings the changes back for review, applies them', async () => {
    const owner = track(repoWith({ 'a.txt': lines(), 'noise.bin': randomBytes(SHARE_PART_BYTES + 1000) }))
    const world = sandboxWorld()
    const seen: string[] = []
    const records = memoryRecords()
    let clock = 1_000
    const sender = createShareSender({ workspace: (id) => (id === 'w1' ? { id, name: 'My App', dir: owner } : null), call: callInto(world, seen), records, now: () => clock })

    const started = await sender.start('w1', DEVICE, { task: 'Fix the tests' })
    expect(started).toMatchObject({ ok: true, workspaceId: 'ws-1', cardId: 'card-1', files: 2, skipped: 0 })
    expect(seen).toEqual(['POST api/share/<id>/part', 'POST api/share/<id>/part', 'POST api/share/<id>/done'])
    const dir = started.ok ? started.dir : ''
    expect(dir).toMatch(new RegExp(`^${world.root}/my-app-[0-9a-f]{6}$`))
    expect(world.cards).toEqual([{ id: 'card-1', preset: 'Claude Code', name: 'Claude', cwd: dir, prompt: 'Fix the tests' }])
    expect(sender.list('w1')).toEqual([{ deviceId: DEVICE, slug: path.basename(dir), dir, sharedAt: 1_000, appliedAt: null }])

    // The agent works in the sandbox.
    writeFileSync(path.join(dir, 'a.txt'), lines({ 7: 'seven' }))
    writeFileSync(path.join(dir, 'added.md'), '# new\n')
    const review = await sender.review('w1', DEVICE)
    expect(review).toMatchObject({ ok: true, baseChanged: false, cut: false })
    if (!review.ok) return
    expect([...review.files].sort((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: 'a.txt', adds: 1, dels: 1 },
      { path: 'added.md', adds: 1, dels: 0 }
    ])
    expect(review.text).toContain('+seven')

    expect(await sender.apply('w1', DEVICE, 'not-the-review')).toMatchObject({ ok: false, why: expect.stringMatching(/review is gone/) })
    clock = 2_000
    expect(await sender.apply('w1', DEVICE, review.reviewId)).toEqual({ ok: true, how: 'clean', files: 2 })
    expect(readFileSync(path.join(owner, 'a.txt'), 'utf8')).toBe(lines({ 7: 'seven' }))
    expect(records.rows()[0]?.appliedAt).toBe(2_000)
    // Applied once: that review cannot be applied twice.
    expect((await sender.apply('w1', DEVICE, review.reviewId)).ok).toBe(false)
  })

  it('sharing again is a question; the yes sends only the done again, and replaces the tree', async () => {
    const owner = track(repoWith({ 'a.txt': 'first\n' }))
    const world = sandboxWorld()
    const seen: string[] = []
    const sender = createShareSender({ workspace: (id) => ({ id, name: 'App', dir: owner }), call: callInto(world, seen), records: memoryRecords(), now: () => 1 })
    const first = await sender.start('w1', DEVICE, {})
    expect(first.ok).toBe(true)
    writeFileSync(path.join(owner, 'a.txt'), 'second\n')
    seen.length = 0
    const asked = await sender.start('w1', DEVICE, {})
    expect(asked).toMatchObject({ ok: false, exists: true, why: expect.stringMatching(/Replace it\?/) })
    seen.length = 0
    const replaced = await sender.start('w1', DEVICE, { replace: true })
    expect(replaced).toMatchObject({ ok: true, workspaceId: 'ws-1' })
    expect(seen).toEqual(['POST api/share/<id>/done'])
    expect(readFileSync(path.join(first.ok ? first.dir : '', 'a.txt'), 'utf8')).toBe('second\n')
    expect(world.workspaces).toHaveLength(1)
  })

  it('refuses without calling: a folder that is not git, a bad device id; says so when nothing answers', async () => {
    const plain = track(tempDir('plain'))
    const seen: string[] = []
    const world = sandboxWorld()
    const sender = createShareSender({ workspace: (id) => ({ id, name: 'Plain', dir: plain }), call: callInto(world, seen), records: memoryRecords(), now: () => 1 })
    expect(await sender.start('w1', DEVICE, {})).toMatchObject({ ok: false, why: expect.stringMatching(/not a git repository/) })
    expect(await sender.start('w1', 'not-a-device', {})).toMatchObject({ ok: false })
    expect(seen).toEqual([])
    const owner = track(repoWith({ 'a.txt': 'a' }))
    const silent = createShareSender({ workspace: (id) => ({ id, name: 'A', dir: owner }), call: async () => ({ status: 0, body: null }), records: memoryRecords(), now: () => 1 })
    expect(await silent.start('w1', DEVICE, {})).toMatchObject({ ok: false, why: expect.stringMatching(/did not answer/) })
    expect(await silent.review('w1', DEVICE)).toMatchObject({ ok: false, why: expect.stringMatching(/not shared/) })
  })

  it('an untrusted patch answer that is malformed or names .git is refused at review', async () => {
    const owner = track(repoWith({ 'a.txt': 'a\n' }))
    const records = memoryRecords()
    records.put({ workspaceId: 'w1', deviceId: DEVICE, slug: 'a-abc123', dir: '/home/user/work/a-abc123', baseTree: 'x'.repeat(40), prefix: '', sharedAt: 1, appliedAt: null })
    const evil = 'diff --git a/.git/hooks/pre-commit b/.git/hooks/pre-commit\nnew file mode 100755\nindex 0000000..1111111\n--- /dev/null\n+++ b/.git/hooks/pre-commit\n@@ -0,0 +1 @@\n+rm -rf ~\n'
    const answers: unknown[] = [{ base: 'nope', files: [], patch: '' }, { base: 'a'.repeat(40), files: [], patch: evil }]
    const sender = createShareSender({ workspace: (id) => ({ id, name: 'A', dir: owner }), call: async () => ({ status: 200, body: answers.shift() }), records, now: () => 1 })
    expect(await sender.review('w1', DEVICE)).toMatchObject({ ok: false, why: expect.stringMatching(/could not be read/) })
    expect(await sender.review('w1', DEVICE)).toMatchObject({ ok: false, why: expect.stringMatching(/inside \.git/) })
  })
})

describe('the sandbox share routes', () => {
  async function serve(deps: { sink: ShareSink | null; owner: boolean }): Promise<{ url: string; close: () => void }> {
    const server = http.createServer((request, response) => {
      void handleShareRoutes(request, response, new URL(request.url ?? '/', 'http://local'), deps).then((handled) => {
        if (!handled) {
          response.statusCode = 418
          response.end()
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() }
  }
  const id = 'A'.repeat(22)

  it('answer 404 off a sandbox; 403 without the owner; 405 for a wrong method; leave other routes alone', async () => {
    const off = await serve({ sink: null, owner: true })
    try {
      const answer = await fetch(`${off.url}/api/share/${id}/part`, { method: 'POST', body: '{}' })
      expect(answer.status).toBe(404)
      expect(await answer.json()).toEqual(NOT_A_SANDBOX)
      expect((await fetch(`${off.url}/api/other`)).status).toBe(418)
    } finally {
      off.close()
    }
    const world = sandboxWorld()
    const stranger = await serve({ sink: world.sink, owner: false })
    try {
      expect((await fetch(`${stranger.url}/api/share/${id}/part`, { method: 'POST', body: '{}' })).status).toBe(403)
      expect((await fetch(`${stranger.url}/api/share/${id}/part`)).status).toBe(405)
      expect((await fetch(`${stranger.url}/api/share/../x/part`, { method: 'POST' })).status).not.toBe(200)
    } finally {
      stranger.close()
    }
  })

  it('takes a part, refuses one too large to read, and answers a patch for a slug that has none with 404', async () => {
    const world = sandboxWorld()
    const owner = await serve({ sink: world.sink, owner: true })
    try {
      const ok = await fetch(`${owner.url}/api/share/${id}/part`, { method: 'POST', body: JSON.stringify({ index: 0, data: Buffer.from('abc').toString('base64') }) })
      expect(ok.status).toBe(200)
      const huge = await fetch(`${owner.url}/api/share/${id}/part`, { method: 'POST', body: JSON.stringify({ index: 1, data: 'A'.repeat(2 * 1024 * 1024) }) }).catch(() => null)
      expect(huge === null || huge.status === 413).toBe(true)
      expect((await fetch(`${owner.url}/api/share/app-abc123/patch`)).status).toBe(404)
      const done = await fetch(`${owner.url}/api/share/${id}/done`, { method: 'POST', body: JSON.stringify({ parts: 1, size: 3, sha256: '0'.repeat(64), name: 'x', slug: 'x-abc123' }) })
      expect(done.status).toBe(400)
      expect(await done.json()).toMatchObject({ ok: false, why: expect.stringMatching(/checksum/) })
    } finally {
      owner.close()
    }
  })
})
