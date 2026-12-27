import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as zlib from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { COPIES_KEPT, COPY_KEPT_MS, createPackedRollouts, PackedRolloutError, type PackedRolloutsOptions } from '../src/main/codex-packed'
import { WorkspaceStore } from '../src/main/store'
import { streamBlocks, streamOpen } from '../src/main/stream-ipc'
import { handleStreamRoutes } from '../src/main/stream-routes'
import { createStreamService } from '../src/main/stream-service'
import { TraceReader } from '../src/main/trace'
import type { TerminalNodeData } from '../src/shared/model'

const NAME = 'rollout-2026-11-12T11-31-48-01a1cdcf-0000-7000-8000-00000000c0de.jsonl'
const WORDS = readFileSync(path.join(__dirname, 'fixtures/codex-backtrack/2026/11/12', NAME))
const pack = (bytes: Buffer): Buffer => zlib.zstdCompressSync(bytes)
const temp = (name: string): string => mkdtempSync(path.join(tmpdir(), `codex-packed-${name}-`))

function tree() {
  const sessionsDir = temp('sessions')
  const day = path.join(sessionsDir, '2026/11/12')
  mkdirSync(day, { recursive: true })
  const file = path.join(day, NAME)
  return { sessionsDir, day, file, dir: path.join(temp('copies'), 'unpacked') }
}

/** A path as it stands inside JSON: Windows' backslashes are doubled there. */
const inJson = (file: string): string => JSON.stringify(file).slice(1, -1)
const copiesIn = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : [])

/** A card of a rollout, its stream as the daemon composes it, and its HTTP door. */
function bed(options: Partial<PackedRolloutsOptions> = {}, reads = true) {
  const at = tree()
  writeFileSync(`${at.file}.zst`, pack(WORDS))
  const store = new WorkspaceStore(temp('ws'))
  const node = store.addNode({
    kind: 'terminal', id: 'card', name: 'Card', preset: 'Codex', command: 'codex', cwd: '/work', orch: false, role: null,
    position: { x: 0, y: 0 }, size: { width: 400, height: 300 }
  } as TerminalNodeData) as TerminalNodeData
  store.updateNodeUnsafe(node.id, { codexSessionRef: at.file })
  const traces = new TraceReader(store, { codexSessionsDir: at.sessionsDir })
  const packed = createPackedRollouts({ dir: at.dir, sessionsDir: at.sessionsDir, ...options })
  const stream = createStreamService({
    nodeOf: (id) => (store.nodeAcrossWorkspaces(id)?.node as TerminalNodeData | undefined) ?? null,
    documentOf: (file, kind) => traces.documentOf(file, kind),
    fileOf: (n) => traces.watchSpec(n.id)?.file ?? null,
    ...(reads ? { packed } : {}),
    stateOptions: { dir: temp('state') },
    markOptions: { dir: temp('marks') }
  })
  const get = async (leaf: string): Promise<{ status: number; body: any }> => {
    let status = 0
    let text = ''
    const response = {
      setHeader: () => undefined,
      writeHead: (code: number) => void (status = code),
      end: (said: string) => void (text = String(said))
    } as unknown as ServerResponse
    const url = new URL(`http://machine/api/terminal/${node.id}/stream${leaf}`)
    await handleStreamRoutes({ method: 'GET', url: url.pathname, headers: {} } as IncomingMessage, response, url, { stream })
    return { status, body: JSON.parse(text) }
  }
  return { ...at, node, stream, get }
}

describe('a card whose rollout Codex has packed', () => {
  it('opens on the words the plain rollout has, and its Codex folder stays as it was', async () => {
    const before = bed({}, false)
    const empty = await before.get('/open?window=1')
    expect([empty.body.window.blocks.length, empty.body.tail.block]).toEqual([0, null])

    const card = bed()
    const listed = readdirSync(card.day)
    const opened = await card.get('/open?window=1')
    expect(opened.status).toBe(200)
    expect(opened.body.window.blocks.length).toBeGreaterThan(1)
    expect(readdirSync(card.day)).toEqual(listed)
    expect(readFileSync(`${card.file}.zst`)).toEqual(pack(WORDS))

    const plain = bed({}, false)
    writeFileSync(plain.file, WORDS)
    const same = await plain.get('/open?window=1')
    const told = (body: unknown, dir: string): unknown => JSON.parse(JSON.stringify(body).replaceAll(inJson(dir), 'SESSIONS'))
    expect(told(opened.body, card.sessionsDir)).toEqual(told(same.body, plain.sessionsDir))
    expect(JSON.stringify(opened.body)).not.toContain(inJson(card.dir))
  })

  it('opens at once after a poll said it was missing, by the page and by the window\'s own door', async () => {
    const card = bed()
    expect((await card.get('/index')).body.total).toBe(0)
    expect((await card.get('/blocks?limit=20')).body.blocks.length).toBeGreaterThan(1)
    const own = bed()
    await own.stream.checkpoints(own.node.id)
    const deps = { stream: own.stream, turnHistory: async () => [] }
    expect((await streamOpen(own.node.id, deps, true))?.window?.blocks.length).toBeGreaterThan(1)
    expect((await streamBlocks(own.node.id, { limit: 20 }, deps)).blocks.length).toBeGreaterThan(1)
  })

  it('is not unpacked by what is polled', async () => {
    const card = bed()
    await card.get('/index')
    await card.stream.checkpoints(card.node.id)
    await card.stream.blocks(card.node.id)
    await card.stream.tailState(card.node.id)
    await card.stream.materialised?.(card.node.id)
    expect(copiesIn(card.dir)).toEqual([])
  })

  it('is read from its own file the moment a resume has unpacked it', async () => {
    const card = bed()
    const packed = (await card.get('/blocks?limit=20')).body
    const last = JSON.stringify({ timestamp: '2026-12-27T00:00:00.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'and now go on' } })
    writeFileSync(card.file, Buffer.concat([WORDS, Buffer.from(`${last}\n`)]))
    rmSync(`${card.file}.zst`)
    await new Promise((done) => setTimeout(done, 300)) // the chain is reused for a quarter second
    const resumed = (await card.get('/blocks?limit=20')).body
    expect(resumed.blocks.slice(0, packed.blocks.length - 1).map((b: { id: string }) => b.id)).toEqual(packed.blocks.slice(0, -1).map((b: { id: string }) => b.id))
    expect(resumed.blocks.at(-1).prompt).toBe('and now go on')
  })

  it.each([
    ['is not zstd', {}, Buffer.from('not packed at all'), /cannot be read/],
    ['was cut short', {}, pack(WORDS).subarray(0, 900), /cannot be read/],
    ['lacks its last byte', {}, pack(WORDS).subarray(0, -1), /cannot be read/],
    ['goes on after its end', {}, Buffer.concat([pack(WORDS), pack(WORDS)]), /cannot be read/],
    ['is larger than is read', { maxBytes: 1000 }, pack(WORDS), /more than is read here/]
  ])('says why in words when the packed file %s', async (_what, options, bytes, words) => {
    const card = bed(options)
    writeFileSync(`${card.file}.zst`, bytes)
    for (const leaf of ['/open?window=1', '/blocks?limit=20']) {
      const { status, body } = await card.get(leaf)
      expect([status, body.error]).toEqual([500, expect.stringMatching(words)])
      expect(body.error).not.toContain(card.sessionsDir)
    }
    expect(copiesIn(card.dir)).toEqual([])
  })

  it('stays as it was where this Node has no zstd', async () => {
    const card = bed({ decompressor: undefined })
    const { status, body } = await card.get('/open?window=1')
    expect([status, body.window.blocks]).toEqual([200, []])
  })
})

describe('the copies', () => {
  const made = async (at: ReturnType<typeof tree>, options: Partial<PackedRolloutsOptions> = {}) => {
    const packed = createPackedRollouts({ dir: at.dir, sessionsDir: at.sessionsDir, ...options })
    return { packed, unpack: (file: string) => packed.unpack(file) }
  }

  it('are the same bytes, for this person alone, made once for those who ask together', async () => {
    const at = tree()
    writeFileSync(`${at.file}.zst`, pack(WORDS))
    let unpacks = 0
    const { packed } = await made(at, { decompressor: () => (unpacks++, zlib.createZstdDecompress()) })
    expect(packed.standIn(at.file)).toBeNull()
    await Promise.all([packed.unpack(at.file), packed.unpack(at.file)])
    await packed.unpack(at.file)
    const copy = packed.standIn(at.file) as string
    expect(unpacks).toBe(1)
    expect(readFileSync(copy)).toEqual(WORDS)
    expect(path.basename(copy)).toBe(NAME)
    if (process.platform !== 'win32') expect(statSync(copy).mode & 0o777).toBe(0o600)
  })

  it('are made of every shape a whole file has', async () => {
    const params = zlib.constants
    const sizes = [0, 1, 200, 300, 70_000, 400_000]
    for (const size of sizes) {
      for (const options of [{}, { params: { [params.ZSTD_c_checksumFlag]: 1 } }, { params: { [params.ZSTD_c_contentSizeFlag]: 0 } }]) {
        for (const words of [Buffer.alloc(size, 'a'), Buffer.from(Array.from({ length: size }, (_, i) => (i * 7919) % 251))]) {
          const at = tree()
          writeFileSync(`${at.file}.zst`, zlib.zstdCompressSync(words, options))
          const { packed } = await made(at)
          await packed.unpack(at.file)
          expect(readFileSync(packed.standIn(at.file) as string).equals(words)).toBe(true)
        }
      }
    }
  })

  it('are made again when the packed file is another', async () => {
    const at = tree()
    writeFileSync(`${at.file}.zst`, pack(WORDS))
    const { packed } = await made(at)
    await packed.unpack(at.file)
    const more = Buffer.concat([WORDS, Buffer.from('{}\n')])
    writeFileSync(`${at.file}.zst`, pack(more))
    expect(packed.standIn(at.file)).toBeNull()
    await packed.unpack(at.file)
    expect(readFileSync(packed.standIn(at.file) as string)).toEqual(more)
  })

  it('are made of nothing but a kept rollout\'s own packed file, inside the sessions folder', async () => {
    const at = tree()
    const outside = path.join(temp('outside'), NAME)
    writeFileSync(`${outside}.zst`, pack(WORDS))
    const other = path.join(at.day, 'notes.jsonl')
    writeFileSync(`${other}.zst`, pack(WORDS))
    symlinkSync(`${outside}.zst`, `${at.file}.zst`)
    const { packed } = await made(at)
    for (const file of [outside, path.join(at.day, '../../../..', path.basename(path.dirname(outside)), NAME), other, at.file, '', 'x']) {
      await packed.unpack(file)
      expect(packed.standIn(file)).toBeNull()
    }
    expect(copiesIn(at.dir)).toEqual([])
  })

  it('are the last few asked for, none older than a day, and nothing half made', async () => {
    const at = tree()
    const { packed } = await made(at)
    const files = Array.from({ length: COPIES_KEPT + 3 }, (_, i) => path.join(at.day, NAME.replace('beef', 'c0de').replace('T11-31', `T1${i}-31`)))
    const age = (file: string, ms: number): void => {
      const when = new Date(Date.now() - ms)
      utimesSync(path.dirname(packed.standIn(file) as string), when, when)
    }
    for (const [i, file] of files.slice(0, -1).entries()) {
      writeFileSync(`${file}.zst`, pack(WORDS))
      await packed.unpack(file)
      age(file, (files.length - i) * 60_000)
    }
    expect(copiesIn(at.dir)).toHaveLength(COPIES_KEPT)
    const kept = files.filter((file) => packed.standIn(file) !== null)
    age(kept[1], COPY_KEPT_MS + 60_000)
    mkdirSync(path.join(at.dir, `${'a'.repeat(32)}.part`))
    mkdirSync(path.join(at.dir, 'somebody-else'))
    await packed.unpack(kept[0]) // asked for again: the newest now
    const last = files.at(-1) as string
    writeFileSync(`${last}.zst`, pack(WORDS))
    await packed.unpack(last)
    expect(packed.standIn(kept[0])).not.toBeNull()
    expect(packed.standIn(kept[1])).toBeNull()
    expect(copiesIn(at.dir)).toContain('somebody-else')
    expect(copiesIn(at.dir).some((name) => name.endsWith('.part'))).toBe(false)
  })

  it('refuse in words of their own kind, once for a file that cannot be read', async () => {
    const at = tree()
    writeFileSync(`${at.file}.zst`, pack(WORDS))
    let tried = 0
    const { packed } = await made(at, { maxBytes: 1000, decompressor: () => (tried++, zlib.createZstdDecompress()) })
    await expect(packed.unpack(at.file)).rejects.toBeInstanceOf(PackedRolloutError)
    await expect(packed.unpack(at.file)).rejects.toBeInstanceOf(PackedRolloutError)
    expect(tried).toBe(1)
  })
})
