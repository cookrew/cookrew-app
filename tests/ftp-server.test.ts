// THE FTP DOOR (main/ftp/ftp-server.ts): FTPS only, one account, passive only,
// the tree is the machine's file artifacts (artifacts-volume.ts). Real sockets,
// real TLS, the daemon's own client (ftp-client.ts) on the other end.
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough, Readable, Writable } from 'node:stream'
import { setTimeout as pause } from 'node:timers/promises'
import tls from 'node:tls'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ensureCert } from '../src/main/cert'
import { keepAsCard, type StoredFile } from '../src/main/file-artifacts'
import { artifactsVolume } from '../src/main/ftp/artifacts-volume'
import { ftpGet, ftpList, ftpPut, type FtpTarget } from '../src/main/ftp/ftp-client'
import { startFtpServer, type FtpLimits, type FtpServer } from '../src/main/ftp/ftp-server'
import type { BrowserNodeData, CanvasNode } from '../src/shared/model'

const dirs: string[] = []
const servers: FtpServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const tmp = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ftp-'))
  dirs.push(dir)
  return dir
}

let cert: { key: Buffer; cert: Buffer }
beforeAll(() => {
  const made = ensureCert({ ips: ['127.0.0.1'], dnsNames: ['localhost'] }, tmp())
  if (!made) throw new Error('no cert')
  cert = made
})

const PASSWORD = 'a-long-enough-test-password-xyz'

async function door(limits: Partial<FtpLimits> = {}) {
  const store = tmp()
  const nodes = new Map<string, CanvasNode[]>([['w1', []], ['w2', []]])
  const keep = (id: string, stored: StoredFile) =>
    keepAsCard({ nodes: () => nodes.get(id) ?? [], add: (n: BrowserNodeData) => (nodes.get(id)!.push(n), n) }, stored)
  const volume = artifactsVolume({
    storeDir: store,
    workspaces: () => [{ id: 'w1', slug: 'apps' }, { id: 'w2', slug: 'data' }],
    focusedId: () => 'w1',
    nodes: (id) => nodes.get(id) ?? [],
    keep
  })
  const server = await startFtpServer({ host: '127.0.0.1', port: 0, tls: cert, user: 'cookrew', password: () => PASSWORD, volume, limits })
  servers.push(server)
  const target: FtpTarget = { host: '127.0.0.1', port: server.port, user: 'cookrew', password: PASSWORD, timeoutMs: 10_000 }
  return { server, target, nodes, store }
}

const sink = (): { stream: Writable; bytes: () => Buffer } => {
  const chunks: Buffer[] = []
  return {
    stream: new Writable({ write: (c, _e, done) => (chunks.push(c as Buffer), done()) }),
    bytes: () => Buffer.concat(chunks)
  }
}

/** A raw control line, for what the client never says. */
async function raw(port: number, lines: string[]): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1')
    let heard = ''
    socket.on('data', (d) => (heard += d.toString()))
    socket.on('connect', async () => {
      for (const line of lines) {
        socket.write(`${line}\r\n`)
        await new Promise((r) => setTimeout(r, 60))
      }
      socket.end()
    })
    socket.on('close', () => resolve(heard))
  })
}

describe('a file sent in', () => {
  it('lands in the store by hash and becomes a pinned file card in that workspace', async () => {
    const { target, nodes, store } = await door()
    const apk = Buffer.alloc(2 * 1024 * 1024 + 17, 3)
    const said = await ftpPut(target, '/data/app-release.apk', Readable.from([apk]))
    const hash = createHash('sha256').update(apk).digest('hex')
    expect(said).toContain(hash)
    expect(readFileSync(path.join(store, hash, 'app-release.apk'))).toEqual(apk)
    const card = nodes.get('w2')![0] as BrowserNodeData
    expect(card).toMatchObject({ pinned: true, file: { name: 'app-release.apk', size: apk.length, hash } })
    expect(nodes.get('w1')).toHaveLength(0)
  })

  it('at / goes to the workspace in front, and is read back whole', async () => {
    const { target } = await door()
    await ftpPut(target, 'model.bin', Readable.from([Buffer.from('weights')]))
    expect(await ftpList(target, '/apps')).toEqual(['model.bin'])
    expect(await ftpList(target, '/')).toEqual(['apps', 'data'])
    const got = sink()
    await ftpGet(target, '/apps/model.bin', got.stream)
    expect(got.bytes().toString()).toBe('weights')
  })

  it('over the size cap is cut off and nothing is kept', async () => {
    const { target, nodes } = await door({ maxFileBytes: 1024 })
    await expect(ftpPut(target, '/apps/big.bin', Readable.from([Buffer.alloc(64 * 1024)]))).rejects.toThrow(/552/)
    expect(nodes.get('w1')).toHaveLength(0)
  })
})

/** Start a real transfer, but let the test decide when (or whether) data TLS begins. */
async function beforeDataTls(target: FtpTarget, run: (data: net.Socket, reply: () => Promise<string | undefined>) => Promise<void>) {
  const raw = net.connect(target.port, target.host)
  try {
    const [greeting] = await once(raw, 'data')
    expect(String(greeting)).toMatch(/^220 /)
    const auth = once(raw, 'data')
    raw.write('AUTH TLS\r\n')
    expect(String((await auth)[0])).toMatch(/^234 /)
    const control = tls.connect({ socket: raw, rejectUnauthorized: false })
    const replies = createInterface({ input: control, crlfDelay: Infinity })
    const lines = replies[Symbol.asyncIterator]()
    const reply = async () => (await lines.next()).value as string | undefined
    const ask = async (line: string) => {
      control.write(`${line}\r\n`)
      return reply()
    }
    try {
      await once(control, 'secureConnect')
      for (const [command, code] of [[`USER ${target.user}`, '331'], [`PASS ${target.password}`, '230'], ['PBSZ 0', '200'], ['PROT P', '200'], ['TYPE I', '200']]) {
        expect(await ask(command)).toMatch(new RegExp(`^${code} `))
      }
      const port = Number(/\(\|\|\|(\d+)\|\)/.exec((await ask('EPSV')) ?? '')?.[1])
      const data = net.connect(port, target.host)
      try {
        await once(data, 'connect')
        expect(await ask('STOR /apps/test.bin')).toMatch(/^150 /)
        await run(data, reply)
      } finally {
        data.destroy()
      }
    } finally {
      replies.close()
      control.destroy()
    }
  } finally {
    raw.destroy()
  }
}

describe('the data line’s TLS wait', () => {
  const dataWaitMs = 150
  const stillMs = 1200

  it('takes TLS after the shorter passive-port wait has elapsed', async () => {
    const { target, nodes } = await door({ dataWaitMs, stillMs })
    await beforeDataTls(target, async (data, reply) => {
      const closed = once(data, 'close').then(() => true)
      expect(await Promise.race([closed, pause(dataWaitMs * 2, false)])).toBe(false)
      const secured = tls.connect({ socket: data, rejectUnauthorized: false })
      await once(secured, 'secureConnect')
      secured.end('hello')
      expect(await reply()).toMatch(/^226 /)
    })
    expect(nodes.get('w1')?.[0]).toMatchObject({ file: { name: 'test.bin', size: 5 } })
  })

  it('closes a data line whose TLS never starts, says why, and discards the part file', async () => {
    const { target, nodes, store } = await door({ dataWaitMs, stillMs: 500 })
    await beforeDataTls(target, async (data, reply) => {
      const closed = once(data, 'close')
      const start = performance.now()
      expect(await reply()).toBe('425 No TLS data line came.')
      await closed
      expect(performance.now() - start).toBeGreaterThan(350)
      await expect.poll(() => readdirSync(path.join(store, '.incoming'))).toEqual([])
    })
    expect(nodes.get('w1')).toEqual([])
  })
})

describe('the door stays narrow', () => {
  it('says nothing but TLS before AUTH TLS: no login in clear', async () => {
    const { server } = await door()
    const heard = await raw(server.port, [`USER cookrew`, `PASS ${PASSWORD}`, 'LIST'])
    expect(heard).toMatch(/^220 /)
    expect(heard).not.toMatch(/^230 /m)
    expect(heard.match(/^530 Use AUTH TLS first/gm)).toHaveLength(3)
  })

  it('a line that is turned away and then reset is heard: nothing is left uncaught', async () => {
    const { server } = await door({ maxClients: 0 })
    const line = new PassThrough()
    server.accept(line, { address: '127.0.0.1', data: async () => { throw new Error('no data line') } })
    expect(line.listenerCount('error')).toBeGreaterThan(0)
    // With no listener this is an uncaught exception, and the run fails on it.
    line.destroy(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))
    await new Promise((resolve) => setImmediate(resolve))
    expect(line.destroyed).toBe(true)
  })

  it('refuses a wrong password, and turns an address away after too many', async () => {
    const { target } = await door({ loginFailures: 2 })
    const wrong = { ...target, password: 'nope' }
    await expect(ftpList(wrong, '/')).rejects.toThrow(/530/)
    await expect(ftpList(wrong, '/')).rejects.toThrow(/530/)
    // Now even the right password is turned away from here.
    await expect(ftpList(target, '/')).rejects.toThrow(/421|closed/)
  }, 15_000)

  it('has no delete, rename or mkdir, and never dials out (no PORT)', async () => {
    const { target } = await door()
    await ftpPut(target, '/apps/a.apk', Readable.from([Buffer.from('a')]))
    // The verbs the client never sends, over a logged-in TLS line, are answered by the server's refusals.
    const tls = await import('node:tls')
    const socket = net.connect(target.port, '127.0.0.1')
    const heard: string[] = []
    const next = () => new Promise<string>((r) => socket.once('data', (d) => r(d.toString())))
    await next()
    socket.write('AUTH TLS\r\n')
    await next()
    const secured = tls.connect({ socket, rejectUnauthorized: false })
    await new Promise((r) => secured.once('secureConnect', r))
    const ask = async (line: string) => {
      const answer = new Promise<string>((r) => secured.once('data', (d) => r(d.toString())))
      secured.write(`${line}\r\n`)
      heard.push(await answer)
    }
    for (const line of ['USER cookrew', `PASS ${PASSWORD}`, 'DELE /apps/a.apk', 'RNFR /apps/a.apk', 'MKD /x', 'PORT 127,0,0,1,4,1', 'PROT C']) await ask(line)
    secured.end()
    expect(heard[1]).toMatch(/^230/)
    expect(heard.slice(2, 5).every((h) => h.startsWith('550'))).toBe(true)
    expect(heard[5]).toMatch(/^502 Passive only/)
    expect(heard[6]).toMatch(/^536/)
  })

  it('reads nothing outside the store and no path climbs out of the tree', async () => {
    const { target } = await door()
    const got = sink()
    await expect(ftpGet(target, '/apps/../../../etc/passwd', got.stream)).rejects.toThrow(/550/)
  })
})
