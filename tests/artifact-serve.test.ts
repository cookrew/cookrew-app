// A file artifact sent as a stream (main/artifact-serve.ts): piped from disk,
// its sha256 as the ETag, a 304 for a device that holds it and a 206 for the
// rest of a fetch that was cut.
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { matchesEtag, parseRange } from '../src/main/artifact-serve'
import { ARTIFACT_MAX_BYTES } from '../src/main/artifact-view'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'

const TOKEN = 'artifact-pairing'
const auth = { authorization: `Bearer ${TOKEN}` }

const dirs: string[] = []
const servers: http.Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A workspace dir with one file of `size` bytes, as a page card shows it. */
async function start(size: number) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'artifact-serve-')))
  dirs.push(dir)
  mkdirSync(path.join(dir, 'out'))
  const file = path.join(dir, 'out', 'report.bin')
  // A pattern with no short period, filled fast: a megabyte test must not spend its time here.
  const seed = Buffer.alloc(Math.min(size, 65_521))
  for (let i = 0; i < seed.length; i += 1) seed[i] = (i * 31 + (i >> 9)) & 0xff
  const bytes = Buffer.alloc(size, seed)
  writeFileSync(file, bytes)
  const url = pathToFileURL(file).href
  const state = {
    name: 'W', dir, dirs: [dir], connections: [],
    nodes: [
      { kind: 'browser', id: 'file1', name: 'report.bin', url, tabs: [{ id: 't', url, title: '' }], activeTabId: 't', position: { x: 0, y: 0 }, size: { width: 1, height: 1 } }
    ]
  }
  const deps = {
    pairingToken: TOKEN,
    store: Object.assign(new EventEmitter(), { focusedState: state, workspaceState: () => state }),
    turns: Object.assign(new EventEmitter(), { list: () => [] }),
    ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'w' }) }
  } as unknown as MobileApiDeps
  const server = http.createServer((request, response) => {
    const at = new URL(request.url ?? '/', `http://${request.headers.host}`)
    void handleMobileApi(request, response, at, deps).then((served) => {
      if (!served) response.writeHead(404).end()
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  return { origin, bytes, file, sha: createHash('sha256').update(bytes).digest('hex') }
}

describe('a file artifact over GET /api/artifact/<id>', () => {
  it('answers the whole file with its sha256 as the ETag and says it takes ranges', async () => {
    const { origin, bytes, sha } = await start(300_000)
    const response = await fetch(`${origin}/api/artifact/file1`, { headers: auth })
    expect(response.status).toBe(200)
    expect(response.headers.get('etag')).toBe(`"${sha}"`)
    expect(response.headers.get('accept-ranges')).toBe('bytes')
    expect(response.headers.get('content-length')).toBe(String(bytes.length))
    expect(response.headers.get('x-cookrew-artifact')).toBe('report.bin')
    expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true)
  })

  // A file goes out with its own type, a page's too. A browser sent to its address must not run it as
  // a page of this origin, nor guess another type for it: whole, in part, and when it is not sent again.
  it('leaves as bytes for whoever fetches it, never as a page: no type guessed, no script, no frame', async () => {
    const { origin, sha } = await start(2_000)
    const answers = await Promise.all([
      fetch(`${origin}/api/artifact/file1`, { headers: auth }),
      fetch(`${origin}/api/artifact/file1`, { headers: { ...auth, range: 'bytes=10-19' } }),
      fetch(`${origin}/api/artifact/file1`, { headers: { ...auth, 'if-none-match': `"${sha}"` } }),
      fetch(`${origin}/api/artifact/file1`, { headers: { ...auth, range: 'bytes=5000-' } })
    ])
    expect(answers.map((answer) => answer.status)).toEqual([200, 206, 304, 416])
    for (const answer of answers) {
      expect(answer.headers.get('x-content-type-options')).toBe('nosniff')
      expect(answer.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox; frame-ancestors 'none'")
      await answer.arrayBuffer()
    }
  })

  it('answers 304 with no body to a device that holds these bytes', async () => {
    const { origin, sha } = await start(50_000)
    const response = await fetch(`${origin}/api/artifact/file1`, { headers: { ...auth, 'if-none-match': `"${sha}"` } })
    expect(response.status).toBe(304)
    expect((await response.arrayBuffer()).byteLength).toBe(0)
    const other = await fetch(`${origin}/api/artifact/file1`, { headers: { ...auth, 'if-none-match': '"0000"' } })
    expect(other.status).toBe(200)
  })

  it('answers the rest of a cut fetch as a 206', async () => {
    const { origin, bytes } = await start(200_000)
    const response = await fetch(`${origin}/api/artifact/file1`, { headers: { ...auth, range: 'bytes=150000-' } })
    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe('bytes 150000-199999/200000')
    expect(Buffer.from(await response.arrayBuffer()).equals(bytes.subarray(150_000))).toBe(true)
    const middle = await fetch(`${origin}/api/artifact/file1`, { headers: { ...auth, range: 'bytes=10-19' } })
    expect(Buffer.from(await middle.arrayBuffer()).equals(bytes.subarray(10, 20))).toBe(true)
  })

  it('a range past the end is refused with the size, and a range of other bytes gets the whole file', async () => {
    const { origin, bytes } = await start(1000)
    const past = await fetch(`${origin}/api/artifact/file1`, { headers: { ...auth, range: 'bytes=1000-' } })
    expect(past.status).toBe(416)
    expect(past.headers.get('content-range')).toBe('bytes */1000')
    const stale = await fetch(`${origin}/api/artifact/file1`, { headers: { ...auth, range: 'bytes=500-', 'if-range': '"another"' } })
    expect(stale.status).toBe(200)
    expect((await stale.arrayBuffer()).byteLength).toBe(bytes.length)
  })

  it('keeps the one-piece cap for a device that reads the answer whole, and lifts it for one that streams', async () => {
    const { origin, bytes } = await start(ARTIFACT_MAX_BYTES + 4096)
    const whole = await fetch(`${origin}/api/artifact/file1`, { headers: auth })
    expect(whole.headers.get('content-type')).toContain('application/json')
    expect(await whole.json()).toMatchObject({ kind: 'unavailable' })
    const streamed = await fetch(`${origin}/api/artifact/file1?stream=1`, { headers: auth })
    expect(streamed.status).toBe(200)
    expect(Buffer.from(await streamed.arrayBuffer()).equals(bytes)).toBe(true)
  }, 30_000)

  it('hashes a changed file again', async () => {
    const { origin, file, sha } = await start(4000)
    const first = await fetch(`${origin}/api/artifact/file1`, { headers: auth })
    expect(first.headers.get('etag')).toBe(`"${sha}"`)
    await first.arrayBuffer()
    writeFileSync(file, Buffer.from('other bytes now'))
    const second = await fetch(`${origin}/api/artifact/file1`, { headers: auth })
    expect(second.headers.get('etag')).toBe(`"${createHash('sha256').update('other bytes now').digest('hex')}"`)
  })
})

describe('parseRange', () => {
  it('reads the three forms and refuses what is outside the file', () => {
    expect(parseRange(undefined, 100)).toBeNull()
    expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 })
    expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 })
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 })
    expect(parseRange('bytes=50-500', 100)).toEqual({ start: 50, end: 99 })
    expect(parseRange('bytes=100-', 100)).toBe('unsatisfiable')
    expect(parseRange('bytes=9-3', 100)).toBe('unsatisfiable')
    expect(parseRange('bytes=0-1,5-6', 100)).toBeNull()
    expect(parseRange('lines=1-2', 100)).toBeNull()
  })
})

describe('matchesEtag', () => {
  it('matches strong, weak and any', () => {
    expect(matchesEtag('"a"', '"a"')).toBe(true)
    expect(matchesEtag('W/"a", "b"', '"b"')).toBe(true)
    expect(matchesEtag('*', '"a"')).toBe(true)
    expect(matchesEtag('"c"', '"a"')).toBe(false)
    expect(matchesEtag(undefined, '"a"')).toBe(false)
  })
})
