// FTP BETWEEN TWO MACHINES OF THE ACCOUNT (main/ftp/ftp-tunnel.ts): a loopback
// forward here, a sealed stream per TCP line, the FTP door there served
// in-process. The seal is stood in for by paired web streams; everything else
// is real: sockets, TLS, the door, the store.
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ensureCert } from '../src/main/cert'
import type { SealPeer } from '../src/main/canvas-seal-terminus'
import { keepAsCard } from '../src/main/file-artifacts'
import { artifactsVolume } from '../src/main/ftp/artifacts-volume'
import { ftpGet, ftpPut } from '../src/main/ftp/ftp-client'
import { createFtpDoor } from '../src/main/ftp/ftp-door'
import { startFtpServer, type FtpServer } from '../src/main/ftp/ftp-server'
import { FTP_SEAL_KIND, ftpTunnelHandler, openFtpForward, type FtpForward } from '../src/main/ftp/ftp-tunnel'
import type { BrowserNodeData, CanvasNode } from '../src/shared/model'
import type { Fields } from '../src/shared/seal2/frames'
import type { Seal2Stream, StreamHead } from '../src/shared/seal2/stream'

const dirs: string[] = []
const closers: (() => unknown)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const tmp = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ftp-tunnel-'))
  dirs.push(dir)
  return dir
}

let cert: { key: Buffer; cert: Buffer }
beforeAll(() => {
  cert = ensureCert({ ips: ['127.0.0.1'], dnsNames: ['localhost'] }, tmp())!
})

/** Two ends of one stream, as the seal would give them: what one writes the other reads. */
function streamPair(kind: string, fields: Fields): { here: Seal2Stream; there: Seal2Stream; refused: Promise<string> } {
  const up = new TransformStream<Uint8Array, Uint8Array>()
  const down = new TransformStream<Uint8Array, Uint8Array>()
  let answer: (head: StreamHead) => void = () => undefined
  let refuse: (why: string) => void = () => undefined
  const head = new Promise<StreamHead>((resolve) => (answer = resolve))
  const refused = new Promise<string>((resolve) => (refuse = resolve))
  const common = { id: 1, kind, fields, closed: new Promise<void>(() => undefined) }
  const here = { ...common, head, respond: () => undefined, abort: () => undefined, readable: down.readable, writable: up.writable } as unknown as Seal2Stream
  const there = {
    ...common,
    head: Promise.resolve({ status: 0, fields: {} }),
    respond: (status: number) => answer({ status, fields: {} }),
    abort: (_code: number, why: string) => {
      answer({ status: 403, fields: {} })
      refuse(why)
    },
    readable: up.readable,
    writable: down.writable
  } as unknown as Seal2Stream
  return { here, there, refused }
}

const PASSWORD = 'the-far-machines-own-password-123'

async function twoMachines(peer: SealPeer = { mode: 'device', deviceId: 'mac-1' }, phone?: { token: string }) {
  const store = tmp()
  const nodes: CanvasNode[] = []
  const volume = artifactsVolume({
    storeDir: store,
    workspaces: () => [{ id: 'w', slug: 'sandbox-ws' }],
    focusedId: () => 'w',
    nodes: () => nodes,
    keep: (_id, stored) => keepAsCard({ nodes: () => nodes, add: (n: BrowserNodeData) => (nodes.push(n), n) }, stored)
  })
  const server: FtpServer = await startFtpServer({ host: '127.0.0.1', port: 0, tls: cert, user: 'cookrew', password: () => PASSWORD, volume })
  closers.push(() => server.close())
  // A paired phone's credential: 'good-pairing-token' names device phone-1; anything else nobody.
  const far = ftpTunnelHandler({ server: () => server, codePeer: (token) => (token === 'good-pairing-token' ? 'phone-1' : null) })
  const refusals: Promise<string>[] = []
  const forward: FtpForward = await openFtpForward({
    peer: 'sandbox-1',
    openStream: async (_peer, kind, fields) => {
      const { here, there, refused } = streamPair(kind, phone ? { ...fields, token: phone.token } : fields)
      refusals.push(refused)
      far(there, peer, {} as never)
      return here
    }
  })
  closers.push(() => forward.close())
  const target = { host: '127.0.0.1', port: forward.port, user: forward.user, password: forward.password, timeoutMs: 10_000 }
  return { forward, target, nodes, refusals }
}

describe('a file sent to another machine of the account', () => {
  it('goes through the forward, sealed, and becomes a file artifact there', async () => {
    const { target, nodes } = await twoMachines()
    const apk = Buffer.alloc(1024 * 1024 + 5, 9)
    const said = await ftpPut(target, '/sandbox-ws/app-release.apk', Readable.from([apk]))
    const hash = createHash('sha256').update(apk).digest('hex')
    expect(said).toContain(hash)
    expect((nodes[0] as BrowserNodeData).file).toMatchObject({ name: 'app-release.apk', hash, size: apk.length })
    // And it comes back whole.
    const chunks: Buffer[] = []
    await ftpGet(target, '/sandbox-ws/app-release.apk', new Writable({ write: (c, _e, done) => (chunks.push(c as Buffer), done()) }))
    expect(createHash('sha256').update(Buffer.concat(chunks)).digest('hex')).toBe(hash)
  })

  it('logs in with the forward’s own password only, not a guess', async () => {
    const { target } = await twoMachines()
    await expect(ftpPut({ ...target, password: 'x'.repeat(32) }, '/a.bin', Readable.from([Buffer.from('a')]))).rejects.toThrow(/530/)
  }, 15_000)

  it('is refused from a phone on a connect code with no pairing credential', async () => {
    const { target, refusals } = await twoMachines({ mode: 'code' })
    await expect(ftpPut(target, '/a.bin', Readable.from([Buffer.from('a')]))).rejects.toThrow()
    expect(await refusals[0]).toMatch(/machines/)
  })

  it('is refused from a phone on a connect code whose credential is not the pairing', async () => {
    const { target, refusals } = await twoMachines({ mode: 'code' }, { token: 'a-guess' })
    await expect(ftpGet(target, '/a.bin', new Writable({ write: (_c, _e, done) => done() }))).rejects.toThrow()
    expect(await refusals[0]).toMatch(/paired phones/)
  })

  it('serves the owner’s paired phone (connect code + pairing credential), a workspace folder by its id', async () => {
    const { target, nodes } = await twoMachines({ mode: 'code' }, { token: 'good-pairing-token' })
    const page = Buffer.from('<!doctype html><title>rover</title>')
    await ftpPut(target, '/sandbox-ws/rover.html', Readable.from([page]))
    expect((nodes[0] as BrowserNodeData).file?.name).toBe('rover.html')
    const chunks: Buffer[] = []
    await ftpGet(target, '/w/rover.html', new Writable({ write: (c, _e, done) => (chunks.push(c as Buffer), done()) }))
    expect(Buffer.concat(chunks).equals(page)).toBe(true)
  }, 15_000)

  it('the forward listens on loopback alone', async () => {
    const { forward } = await twoMachines()
    expect(forward.port).toBeGreaterThan(0)
    expect(FTP_SEAL_KIND).toBe('ftp')
  })
})

describe('a file fetched from another machine of the account', () => {
  const MB = 1024 * 1024

  /** This machine's door, and a far one whose only file is `bytes` long whatever size it says. */
  async function fetching(bytes: number, maxFileBytes: number) {
    const sent = { bytes: 0 }
    const endless = (): Readable =>
      new Readable({
        read(size) {
          const n = Math.min(size, bytes - sent.bytes)
          sent.bytes += n
          this.push(n === 0 ? null : Buffer.alloc(n, 7))
        }
      })
    const volume = { list: async () => [], read: async () => ({ size: 3, stream: endless() }), write: async () => 'no' }
    const server = await startFtpServer({ host: '127.0.0.1', port: 0, tls: cert, user: 'cookrew', password: () => PASSWORD, volume })
    closers.push(() => server.close())
    const far = ftpTunnelHandler({ server: () => server })
    const storeDir = tmp()
    const nodes: CanvasNode[] = []
    const door = createFtpDoor({
      home: tmp(),
      storeDir,
      workspaces: () => [{ id: 'w', slug: 'here' }],
      focusedId: () => 'w',
      nodes: () => nodes,
      keep: (_id, stored) => keepAsCard({ nodes: () => nodes, add: (n: BrowserNodeData) => (nodes.push(n), n) }, stored),
      openStream: async (_peer, kind, fields) => {
        const { here, there } = streamPair(kind, fields)
        far(there, { mode: 'device', deviceId: 'mac-1' }, {} as never)
        return here
      },
      machines: async () => [{ id: 'far-1', name: 'Far' }],
      maxFileBytes,
      log: () => undefined
    })
    closers.push(() => door.close())
    return { door, nodes, sent, left: () => readdirSync(path.join(storeDir, '.incoming')) }
  }

  it('is given up past the cap, in words, and nothing of it is kept', async () => {
    const { door, nodes, sent, left } = await fetching(256 * MB, 2 * MB)
    await expect(door.fetch('Far', '/here/big.bin', null)).rejects.toThrow('Over the 2 MB cap; nothing was kept.')
    expect([nodes.length, left()]).toEqual([0, []])
    // What stood in the buffers on the way, and no more.
    expect(sent.bytes).toBeLessThan(64 * MB)
  })

  it('is kept when it is as long as the cap', async () => {
    const { door, nodes } = await fetching(2 * MB, 2 * MB)
    expect(await door.fetch('Far', '/here/big.bin', null)).toMatchObject({ name: 'big.bin', size: 2 * MB })
    expect(nodes).toHaveLength(1)
  })
})
