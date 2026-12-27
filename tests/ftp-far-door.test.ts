// A DOOR THAT DOES NOT BEHAVE, AT EITHER END (main/ftp/ftp-client.ts, main/ftp/ftp-server.ts): the far end is a machine of
// the account, and may be broken or no longer the person's. What it sends is counted, never gathered without end.
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Duplex, PassThrough, Readable, Writable } from 'node:stream'
import tls from 'node:tls'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ensureCert } from '../src/main/cert'
import { ftpGet, ftpList, ftpPut, LISTING_MAX, REPLY_MAX, type FtpTarget } from '../src/main/ftp/ftp-client'
import { FTP_STILL_MS } from '../src/main/ftp/ftp-clock'
import { FTP_LIMITS, startFtpServer, type FtpServer } from '../src/main/ftp/ftp-server'
import { SILENT_MS } from '../src/shared/seal2/spec'

const dir = mkdtempSync(path.join(tmpdir(), 'ftp-far-'))
let cert: { key: Buffer; cert: Buffer }
beforeAll(() => {
  const made = ensureCert({ ips: ['127.0.0.1'], dnsNames: ['localhost'] }, dir)
  if (!made) throw new Error('no cert')
  cert = made
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const cleanup: Array<() => void> = []
afterEach(() => cleanup.splice(0).reverse().forEach((run) => run()))
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const listen = async (onLine: (socket: net.Socket) => void): Promise<number> => {
  const server = net.createServer((socket) => {
    socket.on('error', () => undefined)
    cleanup.push(() => socket.destroy())
    onLine(socket)
  })
  cleanup.push(() => server.close())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as net.AddressInfo).port
}

/** Writes `piece` again and again up to `most` bytes, as fast as it is taken; what it got rid of. */
function pour(to: Writable, piece: string, most: number): { sent: number } {
  const state = { sent: 0 }
  const bytes = Buffer.from(piece)
  const more = (): void => {
    while (state.sent < most && !to.destroyed) {
      state.sent += bytes.length
      if (!to.write(bytes)) return void to.once('drain', more)
    }
  }
  more()
  return state
}

interface FarDoor {
  /** What it does once it said 150: the control line, and the data line. */
  readonly transfer: (control: tls.TLSSocket, data: tls.TLSSocket) => void
  /** What it says a file's size is; none: it does not know the word. */
  readonly size?: number
  readonly heard?: string[]
}

/** A door that logs anybody in, and then does as the test says. */
async function farDoor({ transfer, size, heard = [] }: FarDoor): Promise<FtpTarget> {
  // The client dials the data line before it asks for anything on it.
  let dialled: (socket: net.Socket) => void = () => undefined
  const dataLine = new Promise<net.Socket>((resolve) => (dialled = resolve))
  const dataPort = await listen((socket) => dialled(socket))
  const port = await listen((socket) => {
    socket.write('220 Hello.\r\n')
    socket.once('data', () => {
      socket.write('234 TLS now.\r\n')
      const control = new tls.TLSSocket(socket, { isServer: true, ...cert })
      control.on('error', () => undefined)
      control.on('data', (chunk: Buffer) => {
        const verb = chunk.toString().split(/[ \r]/)[0]
        heard.push(verb)
        if (verb === 'SIZE') return void control.write(size === undefined ? '502 What?\r\n' : `213 ${size}\r\n`)
        if (verb === 'EPSV') return void control.write(`229 Here (|||${dataPort}|).\r\n`)
        if (verb === 'RETR' || verb === 'NLST' || verb === 'STOR') {
          void dataLine.then((raw) => {
            const data = new tls.TLSSocket(raw, { isServer: true, ...cert })
            data.on('error', () => undefined)
            data.once('secure', () => transfer(control, data))
            control.write('150 Opening.\r\n')
          })
          return
        }
        control.write(`${{ USER: 331, PASS: 230, PBSZ: 200, PROT: 200, TYPE: 200 }[verb] ?? 221} OK.\r\n`)
      })
    })
  })
  return { host: '127.0.0.1', port, user: 'cookrew', password: 'x'.repeat(24), timeoutMs: 3_000 }
}

const nowhere = (): Writable => new Writable({ write: (_chunk, _encoding, done) => done() })

describe('a far door’s reply', () => {
  const greeted = async (greeting: (socket: net.Socket) => void) => {
    const port = await listen(greeting)
    return ftpGet({ host: '127.0.0.1', port, user: 'u', password: 'p', timeoutMs: 3_000 }, '/x', nowhere())
  }

  it('with no end is given up past 4 KB, in words, and its line is closed', async () => {
    let poured = { sent: 0 }
    let closed = false
    await expect(
      greeted((socket) => {
        socket.on('close', () => (closed = true))
        poured = pour(socket, 'a'.repeat(16 * 1024), 64 * 1024 * 1024)
      })
    ).rejects.toThrow('The FTP server’s reply is too long.')
    await pause(100)
    expect(closed).toBe(true)
    // What the kernel's own buffers took, and no more.
    expect(poured.sent).toBeLessThan(16 * 1024 * 1024)
  })

  it('is counted with all its lines, and in one piece too', async () => {
    const middle = `220-${'a'.repeat(60)}\r\n`
    await expect(greeted((socket) => void pour(socket, middle, 8 * 1024 * 1024))).rejects.toThrow('too long')
    await expect(greeted((socket) => void socket.write(`220 ${'a'.repeat(REPLY_MAX)}\r\n`))).rejects.toThrow('too long')
    // One that keeps inside it is read, whatever pieces it comes in: refused here for its code alone.
    const long = `530-${'b'.repeat(1000)}\r\n530 ${'c'.repeat(REPLY_MAX - 1100)}\r\n`
    await expect(
      greeted(async (socket) => {
        for (let at = 0; at < long.length; at += 700) {
          socket.write(long.slice(at, at + 700))
          await pause(2)
        }
      })
    ).rejects.toThrow(/^FTP greeting: 530 c+$/)
  })

  it('that nobody asked for is not gathered while a file comes', async () => {
    let poured = { sent: 0 }
    const target = await farDoor({
      transfer: (control) => {
        poured = pour(control, '200 And another.\r\n'.repeat(500), 64 * 1024 * 1024)
        // The file never ends by itself: the line that is closed ends it.
      }
    })
    const got = ftpGet(target, '/x', nowhere()).then(
      () => 'done',
      (error: Error) => error.message
    )
    expect(await Promise.race([got, pause(4_000).then(() => 'still waiting')])).toContain('more replies than it was asked for')
    expect(poured.sent).toBeLessThan(16 * 1024 * 1024)
  })
})

describe('a far door’s listing', () => {
  it('holds a folder of tens of thousands of names', async () => {
    const names = Array.from({ length: 40_000 }, (_, n) => `a file with an ordinary name ${n}.bin`)
    const target = await farDoor({
      transfer: (control, data) => {
        data.end(`${names.join('\r\n')}\r\n`)
        control.write('226 Done.\r\n')
      }
    })
    expect(await ftpList(target, '/')).toEqual(names)
  })

  it('is given up past its bound, in words, never cut short', async () => {
    let poured = { sent: 0 }
    const target = await farDoor({ transfer: (_control, data) => void (poured = pour(data, 'name.bin\r\n'.repeat(1600), 64 * 1024 * 1024)) })
    await expect(ftpList(target, '/')).rejects.toThrow('The FTP server’s listing is too long.')
    expect(LISTING_MAX).toBe(4 * 1024 * 1024)
    expect(poured.sent).toBeLessThan(LISTING_MAX + 16 * 1024 * 1024)
  })
})

describe('the door’s own end', () => {
  const servers: FtpServer[] = []
  afterEach(async () => {
    for (const server of servers.splice(0)) await server.close()
  })
  /** A line handed over in process, as the tunnel hands it (ftp-tunnel.ts); `takes`: does its far end take what is written? */
  const handed = async (takes: boolean) => {
    const volume = { list: async () => [], read: async () => null, write: async () => 'no' }
    const server = await startFtpServer({ host: '127.0.0.1', port: 0, tls: cert, user: 'cookrew', password: () => 'x'.repeat(24), volume })
    servers.push(server)
    let said = ''
    const line = new Duplex({ read: () => undefined, write: (chunk: Buffer, _encoding, done) => void ((said += chunk.toString()), takes && done()) })
    line.on('error', () => undefined)
    server.accept(line, { address: 'test', data: async () => Promise.reject(new Error('none')) })
    return { line, said: () => said }
  }

  it('closes on a peer that takes none of its replies', async () => {
    const { line } = await handed(false)
    let most = 0
    for (let sent = 0; sent < 1024 * 1024 && !line.destroyed; sent += 240) {
      line.push(Buffer.from('X\r\n'.repeat(80)))
      await new Promise((resolve) => setImmediate(resolve))
      most = Math.max(most, line.writableLength)
    }
    expect(line.destroyed).toBe(true)
    expect(most).toBeLessThan(512 * 1024)
  })

  it('answers a peer that takes them, however many it sends', async () => {
    const { line, said } = await handed(true)
    for (let n = 0; n < 600; n += 1) {
      line.push(Buffer.from('X\r\n'.repeat(80)))
      await new Promise((resolve) => setImmediate(resolve))
    }
    await pause(50)
    expect(line.destroyed).toBe(false)
    expect(said().split('530 ').length - 1).toBe(600 * 80)
  })

  it('closes on a peer that sends far ahead, says why, and runs none of what waited', async () => {
    const { line, said } = await handed(true)
    line.push(Buffer.from('X\r\n'.repeat(1300)))
    await pause(20)
    expect(said()).toContain('421 Too many commands at once; closing.')
    expect(said()).not.toContain('530 ')
    // What it sends until its line is gone is not answered.
    const before = said()
    line.push(Buffer.from('X\r\n'.repeat(50)))
    await pause(20)
    expect(said()).toBe(before)
  })
})

describe('a transfer that stands still', () => {
  const bytes = (n: number): Buffer => Buffer.alloc(n, 7)
  const servers: FtpServer[] = []
  afterEach(async () => {
    for (const server of servers.splice(0)) await server.close()
  })

  /** The door's own server with one file, `source`, and what became of the file at either end. */
  const door = async (source: () => Readable, stillMs: number) => {
    const file = { closed: false, discarded: false, kept: false }
    const volume = {
      list: async () => [],
      read: async () => ({ size: 1, stream: source().on('close', () => (file.closed = true)) }),
      write: async () => ({ stream: nowhere(), commit: async () => ((file.kept = true), 'Kept.'), discard: async () => void (file.discarded = true) })
    }
    const server = await startFtpServer({ host: '127.0.0.1', port: 0, tls: cert, user: 'cookrew', password: () => 'x'.repeat(24), volume, limits: { stillMs } })
    servers.push(server)
    const target = (still: number): FtpTarget => ({ host: '127.0.0.1', port: server.port, user: 'cookrew', password: 'x'.repeat(24), stillMs: still })
    return { file, target }
  }
  /** `first` bytes, then nothing, and no end. */
  const stops = (first: number): Readable => {
    const stream = new PassThrough()
    stream.write(bytes(first))
    return stream
  }
  const within = <T>(ms: number, what: Promise<T>): Promise<T | string> => Promise.race([what.catch((error: Error) => error.message), pause(ms).then(() => 'still waiting')])

  it('has one clock at both ends, longer than a sealed session waits for a silent far end', () => {
    expect([FTP_STILL_MS, FTP_LIMITS.stillMs]).toEqual([120_000, 120_000])
    expect(FTP_STILL_MS).toBeGreaterThan(SILENT_MS)
  })

  it('ends for who fetches, when the far machine lives and sends nothing more', async () => {
    const target = await farDoor({ transfer: (_control, data) => void data.write(bytes(50_000)) })
    expect(await within(5_000, ftpGet({ ...target, stillMs: 1_000 }, '/x', nowhere()))).toBe('Nothing moved for 1 s; the transfer was given up and nothing was kept.')
  })

  it('ends for who sends, when the far machine takes nothing, after five times as long', async () => {
    const target = await farDoor({ transfer: (_control, data) => void data.pause() })
    const from = Date.now()
    expect(await within(8_000, ftpPut({ ...target, stillMs: 300 }, '/x', Readable.from(Array.from({ length: 400 }, () => bytes(65_536)))))).toBe('Nothing moved for 2 s; the transfer was given up and nothing was kept.')
    expect(Date.now() - from).toBeGreaterThan(1_400)
  })

  it('waits for a far machine’s last word no longer than that either', async () => {
    const target = await farDoor({ transfer: (_control, data) => void data.end(bytes(50_000)) })
    expect(await within(5_000, ftpGet({ ...target, stillMs: 1_000 }, '/x', nowhere()))).toContain('Nothing moved for 1 s')
  })

  it('is not cut while it moves, however slowly, at either end', async () => {
    const slowly = async function* (): AsyncGenerator<Buffer> {
      for (let n = 0; n < 8; n += 1) {
        yield bytes(1_000)
        await pause(300)
      }
    }
    const { file, target } = await door(() => Readable.from(slowly()), 700)
    let got = 0
    await ftpGet(target(700), '/x', new Writable({ write: (chunk: Buffer, _encoding, done) => ((got += chunk.length), done()) }))
    expect(got).toBe(8_000)
    expect(await ftpPut(target(700), '/x', Readable.from(slowly()))).toBe('Kept.')
    expect(file).toEqual({ closed: true, discarded: false, kept: true })
  }, 15_000)

  it('lets go of the file a peer stopped taking, after five times as long: it is the one that sends', async () => {
    const { file, target } = await door(() => new Readable({ read() { this.push(bytes(65_536)) } }), 300)
    const from = Date.now()
    // Its own disk is stuck: it has bytes it did not take, and hears nothing of the line's end.
    void ftpGet(target(6_000), '/x', new Writable({ write: () => undefined })).catch(() => undefined)
    while (!file.closed && Date.now() - from < 5_000) await pause(50)
    expect(file.closed).toBe(true)
    expect(Date.now() - from).toBeGreaterThan(1_400)
  }, 10_000)

  it('is told in the far machine’s own words when its clock was first', async () => {
    const { file, target } = await door(() => stops(50_000), 200)
    expect(await within(8_000, ftpGet(target(60_000), '/x', nowhere()))).toBe('FTP RETR: 426 Nothing moved for 1 s; the transfer was given up and nothing was kept.')
    expect(file.closed).toBe(true)
  }, 10_000)

  it('throws away what a peer stopped sending, and says why', async () => {
    const { file, target } = await door(() => stops(0), 1_000)
    expect(await within(8_000, ftpPut(target(60_000), '/x', stops(50_000)))).toBe('FTP STOR: 426 Nothing moved for 1 s; the transfer was given up and nothing was kept.')
    expect(file).toMatchObject({ discarded: true, kept: false })
  }, 10_000)
})

describe('a far file’s size', () => {
  const MB = 1024 * 1024
  const all = (n: number) => (_control: tls.TLSSocket, data: tls.TLSSocket): void => void data.end(Buffer.alloc(n))

  it('over the cap is refused before a byte of it is asked for', async () => {
    const heard: string[] = []
    const target = await farDoor({ transfer: all(10), size: 2 * MB + 1, heard })
    await expect(ftpGet(target, '/x', nowhere(), 2 * MB)).rejects.toThrow('Over the 2 MB cap; nothing was kept.')
    expect(heard).toContain('SIZE')
    expect(heard).not.toContain('RETR')
  })

  it('that is not said, or is less than what comes, leaves it to the cap as it comes', async () => {
    for (const size of [undefined, 5]) {
      const target = await farDoor({ transfer: all(3 * MB), ...(size === undefined ? {} : { size }) })
      await expect(ftpGet(target, '/x', nowhere(), 2 * MB)).rejects.toThrow('Over the 2 MB cap; nothing was kept.')
    }
  })
})
