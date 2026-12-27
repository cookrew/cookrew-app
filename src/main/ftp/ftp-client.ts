import net from 'node:net'
import type { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import tls from 'node:tls'
import { capped, FTP_FILE_MAX, TooBig } from './ftp-cap'
import { FTP_STILL_MS, SENDER_TIMES, transferClock, type TransferClock } from './ftp-clock'

/**
 * THE DAEMON'S OWN FTPS CLIENT (ftp-server.ts is the other end): what "send
 * this artifact to that machine" and "fetch that file into artifacts" speak,
 * through a sealed forward on loopback (ftp-tunnel.ts). Explicit TLS, PROT P,
 * EPSV, binary — the same few verbs the server takes. The far server's
 * certificate comes from its own machine's CA, so it is trusted by its
 * SHA-256 fingerprint when one is given (pin), and otherwise only because the
 * line under it is the sealed tunnel to a machine of this account.
 *
 * THAT MACHINE MAY BE BROKEN, OR NO LONGER THE PERSON'S: what it says is
 * counted as it comes, and past a bound the line is closed and the error says so.
 */

export interface FtpTarget {
  readonly host: string
  readonly port: number
  readonly user: string
  readonly password: string
  /** The server certificate's fingerprint256 (AA:BB:…), checked when given. */
  readonly pin?: string
  readonly timeoutMs?: number
  /** FTP_STILL_MS, shortened by a test. */
  readonly stillMs?: number
}

/**
 * The most one reply may be, all its lines: what the server takes of a command
 * (ftp-server.ts). The longest that one says is about 400 bytes: a kept file's
 * name (255 at most), size and hash. The app's client has the same bound
 * (native/core/ftps · replyMax).
 */
export const REPLY_MAX = 4 * 1024
/** Replies that may wait to be asked for: a transfer's last word, a goodbye. */
const REPLIES_AHEAD = 16
/** The most a folder's names may be: some 130,000 of them. A folder of 21,000 was 471 KB. */
export const LISTING_MAX = 4 * 1024 * 1024

interface Reply {
  readonly code: number
  readonly text: string
}

class Control {
  /** The line that has not ended yet, and the bytes of its reply's lines before it. */
  private held: Buffer = Buffer.alloc(0)
  private before = 0
  private waiting: ((reply: Reply) => void) | null = null
  private readonly replies: Reply[] = []
  private failure: Error | null = null
  private giveUp: (error: Error) => void = () => undefined
  /** Rejects once this line said more than it may. */
  readonly saidTooMuch = new Promise<never>((_, reject) => (this.giveUp = reject))

  constructor(public socket: net.Socket | tls.TLSSocket) {
    this.listen(socket)
  }

  listen(socket: net.Socket | tls.TLSSocket): void {
    this.socket = socket
    socket.on('data', (chunk: Buffer) => this.take(chunk))
    socket.on('error', (error) => this.fail(error))
    socket.on('close', () => this.fail(new Error('The FTP line closed.')))
  }

  private fail(error: Error): void {
    this.failure ??= error
    const wake = this.waiting
    this.waiting = null
    wake?.({ code: 0, text: error.message })
  }

  /** The line is closed, and whoever waits is told why: for a reply, or for a transfer (session). */
  private tooMuch(why: string): void {
    const error = new Error(why)
    this.fail(error)
    this.giveUp(error)
    this.held = Buffer.alloc(0)
    this.replies.length = 0
    this.socket.destroy()
  }

  private take(chunk: Buffer): void {
    if (this.failure) return
    this.held = this.held.length === 0 ? chunk : Buffer.concat([this.held, chunk])
    for (let end = this.held.indexOf(0x0a); end >= 0; end = this.held.indexOf(0x0a)) {
      this.before += end + 1
      if (this.before > REPLY_MAX) break
      const line = this.held.toString('utf8', 0, end).replace(/\r$/, '')
      this.held = this.held.subarray(end + 1)
      // A reply ends on "ddd " (a multi-line one opens with "ddd-").
      if (!/^\d{3} /.test(line)) continue
      this.before = 0
      const reply = { code: Number(line.slice(0, 3)), text: line.slice(4) }
      const wake = this.waiting
      this.waiting = null
      if (wake) wake(reply)
      else if (this.replies.push(reply) > REPLIES_AHEAD) return this.tooMuch('The FTP server sent more replies than it was asked for.')
    }
    if (this.before > REPLY_MAX || this.before + this.held.length > REPLY_MAX) this.tooMuch('The FTP server’s reply is too long.')
  }

  next(): Promise<Reply> {
    const queued = this.replies.shift()
    if (queued) return Promise.resolve(queued)
    if (this.failure) return Promise.resolve({ code: 0, text: this.failure.message })
    return new Promise((resolve) => (this.waiting = resolve))
  }

  /** A command, and whatever is said to it. */
  ask(line: string): Promise<Reply> {
    this.socket.write(`${line}\r\n`)
    return this.next()
  }

  async send(line: string, ...ok: number[]): Promise<Reply> {
    return expect(await this.ask(line), ok, line)
  }
}

function expect(reply: Reply, ok: readonly number[], what: string): Reply {
  if (!ok.includes(reply.code)) {
    const verb = what.startsWith('PASS ') ? 'PASS' : what
    throw new Error(`FTP ${verb}: ${reply.code} ${reply.text}`)
  }
  return reply
}

function checkPin(socket: tls.TLSSocket, pin: string | undefined): void {
  if (pin === undefined) return
  const seen = socket.getPeerCertificate()?.fingerprint256 ?? ''
  if (seen.toUpperCase() !== pin.toUpperCase()) throw new Error('The FTP server is not the one expected (its certificate does not match).')
}

function startTls(socket: net.Socket, pin: string | undefined, session?: Buffer): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const secured = tls.connect({ socket, rejectUnauthorized: false, session, minVersion: 'TLSv1.2' }, () => {
      try {
        checkPin(secured, pin)
        resolve(secured)
      } catch (error) {
        secured.destroy()
        reject(error)
      }
    })
    secured.once('error', reject)
  })
}

function dial(host: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port }, () => resolve(socket))
    socket.once('error', reject)
  })
}

/** A send the far machine broke off, in its own words when they come with it (a cap, a clock there): a line closed under a write says nothing. */
async function brokeOff(control: Control, error: unknown): Promise<never> {
  const said = await Promise.race([control.next(), new Promise<null>((resolve) => setTimeout(resolve, 1000, null))])
  throw said !== null && said.code >= 400 ? new Error(`FTP STOR: ${said.code} ${said.text}`) : error
}

type Run<T> = (control: Control, data: () => Promise<tls.TLSSocket>, start: (verb: string) => Promise<void>, clock: TransferClock) => Promise<T>

/** A logged-in, TLS, binary session; run() does one transfer and closes it, or it stood still for `stillMs` and is given up. */
async function session<T>(target: FtpTarget, stillMs: number, run: Run<T>): Promise<T> {
  const raw = await dial(target.host, target.port)
  raw.setTimeout(target.timeoutMs ?? 60_000, () => raw.destroy(new Error('The FTP server stopped answering.')))
  const control = new Control(raw)
  control.saidTooMuch.catch(() => undefined)
  const line: { data: net.Socket | null } = { data: null }
  const clock = transferClock(stillMs)
  try {
    expect(await control.next(), [220], 'greeting')
    await control.send('AUTH TLS', 234)
    raw.removeAllListeners('data')
    control.listen(await startTls(raw, target.pin))
    await control.send(`USER ${target.user}`, 331)
    await control.send(`PASS ${target.password}`, 230)
    await control.send('PBSZ 0', 200)
    await control.send('PROT P', 200)
    await control.send('TYPE I', 200)
    const ticket = (control.socket as tls.TLSSocket).getSession()
    const start = async (verb: string): Promise<void> => {
      const epsv = await control.send('EPSV', 229)
      const port = Number(/\(\|\|\|(\d+)\|\)/.exec(epsv.text)?.[1])
      if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`FTP EPSV: ${epsv.text}`)
      line.data = await dial(target.host, port)
      control.socket.write(`${verb}\r\n`)
      expect(await control.next(), [125, 150], verb)
      // The control line is quiet while the bytes move: no idle cut-off on it; the transfer has a clock of its own.
      raw.setTimeout(0)
      clock.start()
    }
    const data = async (): Promise<tls.TLSSocket> => {
      if (!line.data) throw new Error('No data line.')
      return startTls(line.data, target.pin, ticket)
    }
    const result = await Promise.race([run(control, data, start, clock), control.saidTooMuch, clock.stopped])
    control.socket.write('QUIT\r\n')
    control.socket.end()
    return result
  } catch (error) {
    control.socket.destroy()
    line.data?.destroy()
    throw error
  } finally {
    clock.end()
  }
}

const stillOf = (target: FtpTarget): number => target.stillMs ?? FTP_STILL_MS

/** Sends `source` as `path` on the far machine; answers the server's last words (what it kept). */
export function ftpPut(target: FtpTarget, path: string, source: Readable): Promise<string> {
  return session(target, stillOf(target) * SENDER_TIMES, async (control, data, start, clock) => {
    await start(`STOR ${path}`)
    await pipeline(source, clock.moved(), await data()).catch((error) => brokeOff(control, error))
    return expect(await control.next(), [226, 250], 'STOR').text
  })
}

/** Fetches `path` from the far machine into `sink`, no more than `max` bytes of it. */
export function ftpGet(target: FtpTarget, path: string, sink: Writable, max = FTP_FILE_MAX): Promise<void> {
  return session(target, stillOf(target), async (control, data, start, clock) => {
    // Refused before it comes, where the far machine says its size; one that says less than it sends meets the cap.
    const size = await control.ask(`SIZE ${path}`)
    if (size.code === 213 && Number(size.text) > max) throw new TooBig(max)
    await start(`RETR ${path}`)
    await pipeline(await data(), clock.moved(), capped(max), sink)
    expect(await control.next(), [226, 250], 'RETR')
  })
}

/** The names in a folder of the far machine. */
export function ftpList(target: FtpTarget, dir: string): Promise<string[]> {
  return session(target, stillOf(target), async (control, data, start, clock) => {
    await start(`NLST ${dir}`)
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of await data()) {
      clock.tick()
      size += (chunk as Buffer).length
      if (size > LISTING_MAX) throw new Error('The FTP server’s listing is too long.')
      chunks.push(chunk as Buffer)
    }
    expect(await control.next(), [226, 250], 'NLST')
    return Buffer.concat(chunks).toString('utf8').split(/\r?\n/).filter((line) => line !== '')
  })
}
