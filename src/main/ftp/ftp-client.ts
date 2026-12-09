import net from 'node:net'
import type { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import tls from 'node:tls'

/**
 * THE DAEMON'S OWN FTPS CLIENT (ftp-server.ts is the other end): what "send
 * this artifact to that machine" and "fetch that file into artifacts" speak,
 * through a sealed forward on loopback (ftp-tunnel.ts). Explicit TLS, PROT P,
 * EPSV, binary — the same few verbs the server takes. The far server's
 * certificate comes from its own machine's CA, so it is trusted by its
 * SHA-256 fingerprint when one is given (pin), and otherwise only because the
 * line under it is the sealed tunnel to a machine of this account.
 */

export interface FtpTarget {
  readonly host: string
  readonly port: number
  readonly user: string
  readonly password: string
  /** The server certificate's fingerprint256 (AA:BB:…), checked when given. */
  readonly pin?: string
  readonly timeoutMs?: number
}

interface Reply {
  readonly code: number
  readonly text: string
}

class Control {
  private buffer = ''
  private waiting: ((reply: Reply) => void) | null = null
  private readonly replies: Reply[] = []
  private failure: Error | null = null

  constructor(public socket: net.Socket | tls.TLSSocket) {
    this.listen(socket)
  }

  listen(socket: net.Socket | tls.TLSSocket): void {
    this.socket = socket
    socket.on('data', (chunk: Buffer) => this.take(chunk.toString('utf8')))
    socket.on('error', (error) => this.fail(error))
    socket.on('close', () => this.fail(new Error('The FTP line closed.')))
  }

  private fail(error: Error): void {
    this.failure ??= error
    const wake = this.waiting
    this.waiting = null
    wake?.({ code: 0, text: error.message })
  }

  private take(text: string): void {
    this.buffer += text
    // A reply ends on "ddd " (a multi-line one opens with "ddd-").
    for (;;) {
      const end = this.buffer.search(/(^|\r?\n)\d{3} [^\n]*\r?\n/)
      if (end < 0) return
      const tail = this.buffer.slice(end).replace(/^\r?\n/, '')
      const stop = tail.indexOf('\n') + 1
      const last = tail.slice(0, stop).replace(/\r?\n$/, '')
      const consumed = this.buffer.length - tail.length + stop
      this.buffer = this.buffer.slice(consumed)
      const reply = { code: Number(last.slice(0, 3)), text: last.slice(4) }
      const wake = this.waiting
      this.waiting = null
      if (wake) wake(reply)
      else this.replies.push(reply)
    }
  }

  next(): Promise<Reply> {
    const queued = this.replies.shift()
    if (queued) return Promise.resolve(queued)
    if (this.failure) return Promise.resolve({ code: 0, text: this.failure.message })
    return new Promise((resolve) => (this.waiting = resolve))
  }

  async send(line: string, ...ok: number[]): Promise<Reply> {
    this.socket.write(`${line}\r\n`)
    return expect(await this.next(), ok, line)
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

/** A logged-in, TLS, binary session; run() does one transfer and closes it. */
async function session<T>(target: FtpTarget, run: (c: Control, data: () => Promise<tls.TLSSocket>, start: (verb: string) => Promise<void>) => Promise<T>): Promise<T> {
  const raw = await dial(target.host, target.port)
  raw.setTimeout(target.timeoutMs ?? 60_000, () => raw.destroy(new Error('The FTP server stopped answering.')))
  const control = new Control(raw)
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
    let dataRaw: Promise<net.Socket> | null = null
    const start = async (verb: string): Promise<void> => {
      const epsv = await control.send('EPSV', 229)
      const port = Number(/\(\|\|\|(\d+)\|\)/.exec(epsv.text)?.[1])
      if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`FTP EPSV: ${epsv.text}`)
      dataRaw = dial(target.host, port)
      await dataRaw
      control.socket.write(`${verb}\r\n`)
      expect(await control.next(), [125, 150], verb)
      // The control line is quiet while the bytes move: no idle cut-off on it until the transfer's last word.
      raw.setTimeout(0)
    }
    const data = async (): Promise<tls.TLSSocket> => {
      if (!dataRaw) throw new Error('No data line.')
      return startTls(await dataRaw, target.pin, ticket)
    }
    const result = await run(control, data, start)
    control.socket.write('QUIT\r\n')
    control.socket.end()
    return result
  } catch (error) {
    control.socket.destroy()
    throw error
  }
}

/** Sends `source` as `path` on the far machine; answers the server's last words (what it kept). */
export function ftpPut(target: FtpTarget, path: string, source: Readable): Promise<string> {
  return session(target, async (control, data, start) => {
    await start(`STOR ${path}`)
    await pipeline(source, await data())
    return expect(await control.next(), [226, 250], 'STOR').text
  })
}

/** Fetches `path` from the far machine into `sink`. */
export function ftpGet(target: FtpTarget, path: string, sink: Writable): Promise<void> {
  return session(target, async (control, data, start) => {
    await start(`RETR ${path}`)
    await pipeline(await data(), sink)
    expect(await control.next(), [226, 250], 'RETR')
  })
}

/** The names in a folder of the far machine. */
export function ftpList(target: FtpTarget, dir: string): Promise<string[]> {
  return session(target, async (control, data, start) => {
    await start(`NLST ${dir}`)
    const chunks: Buffer[] = []
    for await (const chunk of await data()) chunks.push(chunk as Buffer)
    expect(await control.next(), [226, 250], 'NLST')
    return Buffer.concat(chunks).toString('utf8').split(/\r?\n/).filter((line) => line !== '')
  })
}
