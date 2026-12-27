import { timingSafeEqual } from 'node:crypto'
import net from 'node:net'
import { PassThrough, Transform, type Duplex } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import tls from 'node:tls'
import { capped, FTP_FILE_MAX, TooBig } from './ftp-cap'
import { FTP_STILL_MS, SENDER_TIMES, StoodStill, transferClock } from './ftp-clock'
import { quotedPath, resolvePath, shownPath } from './ftp-path'
import type { FtpEntry, FtpVolume } from './ftp-volume'

/**
 * THE MACHINE'S FTP DOOR (owner 12-10: 「任何形式的单文件都可以通过ftp在远端设备和算力设备间传递」).
 *
 * An FTP server an ordinary client (lftp, curl, FileZilla) can use, kept as
 * narrow as a door:
 *   - FTPS, explicit: nothing but AUTH TLS, FEAT and QUIT is answered before
 *     the line is TLS, and no file moves on a data line that is not (PROT P).
 *     The password never crosses the wire in clear, and neither do the bytes.
 *   - One account, a password the machine made (ftp-credential.ts); no
 *     anonymous login. Failed logins are counted per address: too many and
 *     that address is turned away for a while.
 *   - Passive only (no PORT/EPRT: the server never dials out, no bounce), and
 *     a data line is taken only from the address of its control line.
 *   - Three verbs on the tree (ftp-volume.ts): list, read, write. No delete,
 *     rename or mkdir. An upload over the size cap is cut off and thrown away.
 */

export interface FtpLimits {
  /** Control lines open at once. */
  readonly maxClients: number
  /** The most one upload may hold. */
  readonly maxFileBytes: number
  /** Per transfer; 0 is no cap. */
  readonly bytesPerSecond: number
  /** A line with nothing said for this long is closed. */
  readonly idleMs: number
  /** Failed logins an address may make within loginWindowMs before it is turned away. */
  readonly loginFailures: number
  readonly loginWindowMs: number
  /** How long a PASV/EPSV waits for the client to open its data line. */
  readonly dataWaitMs: number
  /** How long a transfer may stand still, SENDER_TIMES that for a file sent (ftp-clock.ts). */
  readonly stillMs: number
}

export const FTP_LIMITS: FtpLimits = {
  maxClients: 8,
  maxFileBytes: FTP_FILE_MAX,
  bytesPerSecond: 0,
  idleMs: 5 * 60_000,
  loginFailures: 5,
  loginWindowMs: 10 * 60_000,
  dataWaitMs: 20_000,
  stillMs: FTP_STILL_MS
}

export interface FtpServerOptions {
  readonly host: string
  /** 0: any free port. */
  readonly port: number
  readonly tls: { readonly key: Buffer; readonly cert: Buffer }
  readonly user: string
  /** The password, read at each login (it may be renewed while the server runs). */
  readonly password: () => string
  readonly volume: FtpVolume
  readonly limits?: Partial<FtpLimits>
  readonly log?: (line: string) => void
  readonly now?: () => number
}

/** A passive data line on offer: where the client is told to dial, and the line once it has. */
export interface DataOffer {
  /** The port the client is told (EPSV), on `host` (PASV: IPv4 only). */
  readonly port: number
  readonly host: string
  /** The client's raw line, or null when none came in time. */
  readonly line: Promise<Duplex | null>
  close(): void
}

/** Where a session's data lines come from: TCP ports here, or a tunnel's (ftp-tunnel.ts). */
export type DataPorts = (wait: number) => Promise<DataOffer>

/** A control line handed to the server by something other than its own port (ftp-tunnel.ts). */
export interface AcceptedLine {
  /** Who it is, for the failure count and the log (a tunnel: `seal:<device id>`). */
  readonly address: string
  readonly data: DataPorts
  /** A password this line alone may also log in with (a tunnel's own). */
  readonly password?: string
}

export interface FtpServer {
  readonly port: number
  /** Serves a line that came another way: a sealed tunnel from a machine of this account. */
  accept(line: Duplex, how: AcceptedLine): void
  close(): Promise<void>
}

/** Equal strings, compared in constant time. */
export function sameSecret(given: string, wanted: string): boolean {
  const a = Buffer.from(given, 'utf8')
  const b = Buffer.from(wanted, 'utf8')
  return a.length === b.length && wanted.length > 0 && timingSafeEqual(a, b)
}

/** An IPv4 address as PASV writes it, or null (IPv6 only has EPSV). */
export function pasvAddress(address: string | undefined): string | null {
  const v4 = (address ?? '').replace(/^::ffff:/, '')
  return net.isIPv4(v4) ? v4.split('.').join(',') : null
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** One LIST line, as `ls -l` writes it. */
export function listLine(e: FtpEntry): string {
  const d = new Date(e.mtimeMs)
  const when = `${MONTHS[d.getUTCMonth()]} ${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
  return `${e.kind === 'dir' ? 'drwxr-xr-x' : '-rw-r--r--'} 1 cookrew cookrew ${e.size} ${when} ${e.name}`
}

/** One MLSD line (RFC 3659). */
export function mlsdLine(e: FtpEntry): string {
  const d = new Date(e.mtimeMs)
  const modify = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
  return `type=${e.kind};size=${e.size};modify=${modify}; ${e.name}`
}

/** Bytes at most `bps` a second (0: as fast as they come). */
export function throttle(bps: number, now: () => number = Date.now): Transform {
  if (bps <= 0) return new PassThrough()
  const start = now()
  let sent = 0
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      sent += chunk.length
      setTimeout(() => done(null, chunk), Math.max(0, start + (sent * 1000) / bps - now()))
    }
  })
}

const FEATURES = ['AUTH TLS', 'PBSZ', 'PROT', 'EPSV', 'PASV', 'SIZE', 'MLSD type*;size*;modify*;', 'UTF8']
const BEFORE_TLS = new Set(['AUTH', 'FEAT', 'QUIT', 'NOOP', 'SYST', 'OPTS'])
const REFUSED = new Set(['DELE', 'RMD', 'XRMD', 'MKD', 'XMKD', 'RNFR', 'RNTO', 'APPE', 'SITE', 'STOU'])

export async function startFtpServer(options: FtpServerOptions): Promise<FtpServer> {
  const limits: FtpLimits = { ...FTP_LIMITS, ...options.limits }
  const now = options.now ?? Date.now
  const secureContext = tls.createSecureContext({ key: options.tls.key, cert: options.tls.cert, minVersion: 'TLSv1.2' })
  const failures = new Map<string, number[]>()
  const sessions = new Set<Session>()

  const recentFailures = (address: string): number[] => {
    const kept = (failures.get(address) ?? []).filter((at) => now() - at < limits.loginWindowMs)
    if (kept.length === 0) failures.delete(address)
    else failures.set(address, kept)
    return kept
  }

  const ctx: SessionContext = {
    options,
    limits,
    secureContext,
    turnedAway: (address) => recentFailures(address).length >= limits.loginFailures,
    failed: (address) => failures.set(address, [...recentFailures(address), now()]),
    log: (line) => options.log?.(line)
  }

  const serve = (raw: Duplex, how: AcceptedLine): void => {
    // Heard from the first moment, the line turned away below included: a socket that is reset raises
    // 'error', and one nobody listens to is an uncaught exception, which ends the daemon.
    raw.on('error', () => raw.destroy())
    if (sessions.size >= limits.maxClients || ctx.turnedAway(how.address)) {
      raw.end('421 Not now: too many lines, or too many failed logins from here.\r\n')
      return
    }
    const session = new Session(raw, how, ctx)
    sessions.add(session)
    raw.on('close', () => sessions.delete(session))
  }
  const server = net.createServer((raw) => {
    const address = (raw.remoteAddress ?? '').replace(/^::ffff:/, '')
    serve(raw, { address, data: tcpDataPorts(raw.localAddress ?? options.host, address) })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, options.host, () => resolve())
  })
  const address = server.address()
  return {
    port: typeof address === 'object' && address ? address.port : options.port,
    accept: serve,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sessions) s.end()
        server.close(() => resolve())
      })
  }
}

/** Data lines on a fresh TCP port of the control line's own address, taken only from the client's address. */
export function tcpDataPorts(localAddress: string, client: string): DataPorts {
  const host = localAddress.replace(/^::ffff:/, '')
  return async (wait) => {
    const server = net.createServer()
    const line = new Promise<Duplex | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), wait)
      server.on('connection', (socket) => {
        // Until the session takes it, nobody else hears this line (serve, above, says why).
        socket.on('error', () => socket.destroy())
        if ((socket.remoteAddress ?? '').replace(/^::ffff:/, '') !== client) return void socket.destroy()
        server.close()
        clearTimeout(timer)
        resolve(socket)
      })
      server.on('close', () => resolve(null))
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, host, () => resolve())
    })
    return { port: (server.address() as net.AddressInfo).port, host, line, close: () => server.close() }
  }
}

interface SessionContext {
  readonly options: FtpServerOptions
  readonly limits: FtpLimits
  readonly secureContext: tls.SecureContext
  turnedAway(address: string): boolean
  failed(address: string): void
  log(line: string): void
}

/** Bytes of replies that may wait for a peer to take them: some hundreds of replies. */
const REPLIES_WAITING_MAX = 64 * 1024
/** Commands that may wait while one runs: a client that sends ahead sends a handful. */
const COMMANDS_WAITING_MAX = 100

class Session {
  private line: Duplex
  private secure = false
  private user: string | null = null
  private authed = false
  private prot = false
  private cwd: string[] = []
  private passive: DataOffer | null = null
  private pending = ''
  private queue: Promise<void> = Promise.resolve()
  private waiting = 0
  private over = false
  private idle: NodeJS.Timeout | null = null
  private readonly address: string

  constructor(
    private readonly raw: Duplex,
    private readonly how: AcceptedLine,
    private readonly ctx: SessionContext
  ) {
    this.line = raw
    this.address = how.address
    raw.on('error', () => this.end())
    raw.on('close', () => this.stopIdle())
    raw.on('data', this.onData)
    this.touch()
    this.reply(220, 'Cookrew FTP. TLS only: AUTH TLS first.')
  }

  end(): void {
    this.over = true
    this.stopIdle()
    this.closePassive()
    this.line.end()
    setTimeout(() => this.raw.destroy(), 1000).unref()
  }

  private touch(): void {
    this.stopIdle()
    this.idle = setTimeout(() => {
      this.reply(421, 'Idle too long; closing.')
      this.end()
    }, this.ctx.limits.idleMs)
    this.idle.unref()
  }

  private stopIdle(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = null
  }

  private readonly onData = (chunk: Buffer): void => {
    // Ended: what still comes until the line is gone is nobody's, and what waits is not run.
    if (this.over) return
    this.touch()
    this.pending += chunk.toString('utf8')
    if (this.pending.length > 4096) {
      this.reply(500, 'Line too long.')
      this.end()
      return
    }
    let at: number
    while ((at = this.pending.indexOf('\n')) >= 0) {
      const text = this.pending.slice(0, at).replace(/\r$/, '')
      this.pending = this.pending.slice(at + 1)
      this.waiting += 1
      if (this.waiting > COMMANDS_WAITING_MAX) {
        this.reply(421, 'Too many commands at once; closing.')
        this.end()
        return
      }
      this.queue = this.queue
        .then(() => (this.over ? undefined : this.command(text)))
        .catch(() => this.reply(451, 'Something went wrong here.'))
        .finally(() => {
          this.waiting -= 1
          if (!this.raw.destroyed && !this.over) this.touch()
        })
    }
  }

  private reply(code: number, text: string): void {
    // A peer that asks and takes no answer: they are not gathered for it here.
    if (this.line.writableLength > REPLIES_WAITING_MAX) return void this.raw.destroy()
    if (!this.line.destroyed && this.line.writable) this.line.write(`${code} ${text}\r\n`)
  }

  private async command(text: string): Promise<void> {
    const space = text.indexOf(' ')
    const verb = (space < 0 ? text : text.slice(0, space)).toUpperCase()
    const arg = space < 0 ? '' : text.slice(space + 1)
    this.ctx.log(`${this.address} ${verb === 'PASS' ? 'PASS ****' : text}`)
    if (!this.secure && !BEFORE_TLS.has(verb)) return this.reply(530, 'Use AUTH TLS first: this server talks over TLS only.')
    switch (verb) {
      case 'AUTH':
        return this.startTls(arg)
      case 'FEAT':
        this.line.write(`211-Features:\r\n${FEATURES.map((f) => ` ${f}\r\n`).join('')}211 End\r\n`)
        return
      case 'QUIT':
        this.reply(221, 'Bye.')
        return this.end()
      case 'NOOP':
        return this.reply(200, 'OK.')
      case 'SYST':
        return this.reply(215, 'UNIX Type: L8')
      case 'OPTS':
        return arg.toUpperCase().startsWith('UTF8') ? this.reply(200, 'UTF8 is always on.') : this.reply(501, 'No such option.')
      case 'USER':
        this.user = arg
        this.authed = false
        return this.reply(331, 'Password, please.')
      case 'PASS':
        return this.login(arg)
      case 'PBSZ':
        return this.reply(200, 'PBSZ=0')
      case 'PROT':
        if (arg.toUpperCase() !== 'P') return this.reply(536, 'Only PROT P: the bytes travel over TLS.')
        this.prot = true
        return this.reply(200, 'Data lines are TLS.')
      case 'CCC':
        return this.reply(533, 'The line stays TLS.')
    }
    if (!this.authed) return this.reply(530, 'Log in first.')
    switch (verb) {
      case 'TYPE':
        return this.reply(200, 'Binary.')
      case 'MODE':
      case 'STRU':
        return this.reply(200, 'OK.')
      case 'PWD':
      case 'XPWD':
        return this.reply(257, `${quotedPath(this.cwd)} is here.`)
      case 'CWD':
      case 'XCWD':
        return this.changeDir(arg)
      case 'CDUP':
      case 'XCUP':
        return this.changeDir('..')
      case 'PASV':
      case 'EPSV':
        return this.openPassive(verb)
      case 'PORT':
      case 'EPRT':
        return this.reply(502, 'Passive only (PASV or EPSV).')
      case 'REST':
        return arg.trim() === '0' ? this.reply(350, 'From the start.') : this.reply(502, 'No resuming: send the whole file.')
      case 'SIZE':
        return this.size(arg)
      case 'LIST':
      case 'NLST':
      case 'MLSD':
        return this.list(verb, arg)
      case 'RETR':
        return this.retrieve(arg)
      case 'STOR':
        return this.store(arg)
      case 'ABOR':
        return this.reply(226, 'Nothing to abort.')
    }
    if (REFUSED.has(verb)) return this.reply(550, 'Not here: files are removed or renamed in the Cookrew app.')
    return this.reply(502, 'Not a command this server takes.')
  }

  private startTls(arg: string): void {
    const kind = arg.trim().toUpperCase()
    if (kind !== 'TLS' && kind !== 'SSL' && kind !== 'TLS-C') return this.reply(504, 'AUTH TLS only.')
    if (this.secure) return this.reply(503, 'Already TLS.')
    this.reply(234, 'TLS now.')
    this.raw.removeListener('data', this.onData)
    this.pending = ''
    const secured = new tls.TLSSocket(this.raw, { isServer: true, secureContext: this.ctx.secureContext })
    secured.on('error', () => this.end())
    secured.on('data', this.onData)
    this.line = secured
    this.secure = true
  }

  private async login(pass: string): Promise<void> {
    const { options } = this.ctx
    if (this.user === null) return this.reply(503, 'USER first.')
    if (this.ctx.turnedAway(this.address)) {
      this.reply(421, 'Too many failed logins from here; try later.')
      return this.end()
    }
    const tunnel = this.how.password
    if (this.user === options.user && (sameSecret(pass, options.password()) || (tunnel !== undefined && sameSecret(pass, tunnel)))) {
      this.authed = true
      return this.reply(230, 'Logged in.')
    }
    this.ctx.failed(this.address)
    // A wrong password costs a second: guessing is slow.
    await new Promise((resolve) => setTimeout(resolve, 1000))
    this.reply(530, 'Wrong user or password.')
  }

  private async changeDir(arg: string): Promise<void> {
    const target = resolvePath(this.cwd, arg)
    if (target === null || (await this.ctx.options.volume.list(target)) === null) return this.reply(550, 'No such folder.')
    this.cwd = target
    this.reply(250, `Now in ${shownPath(target)}.`)
  }

  private async size(arg: string): Promise<void> {
    const target = resolvePath(this.cwd, arg)
    const name = target?.at(-1)
    if (!target || name === undefined) return this.reply(550, 'No such file.')
    const entries = await this.ctx.options.volume.list(target.slice(0, -1))
    const hit = entries?.find((e) => e.name === name && e.kind === 'file')
    return hit ? this.reply(213, String(hit.size)) : this.reply(550, 'No such file.')
  }

  private closePassive(): void {
    this.passive?.close()
    this.passive = null
  }

  /** A data line on offer: the client is told where, and opens it before the transfer's verb. */
  private async openPassive(verb: string): Promise<void> {
    this.closePassive()
    let offer: DataOffer
    try {
      offer = await this.how.data(this.ctx.limits.dataWaitMs)
    } catch {
      return this.reply(425, 'No data line can be offered now.')
    }
    const pasv = verb === 'PASV' ? pasvAddress(offer.host) : ''
    if (pasv === null) {
      offer.close()
      return this.reply(425, 'Use EPSV here.')
    }
    this.passive = offer
    if (verb === 'PASV') return this.reply(227, `Entering Passive Mode (${pasv},${offer.port >> 8},${offer.port & 255}).`)
    return this.reply(229, `Entering Extended Passive Mode (|||${offer.port}|).`)
  }

  /**
   * The data line for a transfer: 150 is said first, then its TLS is awaited —
   * a client may open TLS on the data line only once it has heard 150.
   */
  private async dataLine(opening: string): Promise<tls.TLSSocket | null> {
    if (!this.prot) {
      this.reply(521, 'PROT P first: the bytes travel over TLS.')
      return null
    }
    const passive = this.passive
    this.passive = null
    if (!passive) {
      this.reply(425, 'PASV or EPSV first.')
      return null
    }
    this.reply(150, opening)
    // The control line is quiet while bytes move: a long transfer is not idleness (touched again by the next command).
    this.stopIdle()
    const raw = await passive.line
    passive.close()
    const data = raw === null ? null : await this.secured(raw)
    if (!data) this.reply(425, 'No TLS data line came.')
    return data
  }

  /** After 150 the transfer has begun: its idle budget also covers TLS queued behind data on a slow line. */
  private secured(raw: Duplex): Promise<tls.TLSSocket | null> {
    return new Promise((resolve) => {
      const secured = new tls.TLSSocket(raw, { isServer: true, secureContext: this.ctx.secureContext })
      const timer = setTimeout(() => {
        secured.destroy()
        resolve(null)
      }, this.ctx.limits.stillMs)
      secured.once('error', () => {
        clearTimeout(timer)
        resolve(null)
      })
      secured.once('secure', () => {
        clearTimeout(timer)
        resolve(secured)
      })
    })
  }

  private async list(verb: string, arg: string): Promise<void> {
    // `LIST -la`, `LIST -a dir`: the flags are ls's, not a path.
    const path = arg.split(' ').filter((w) => w !== '' && !w.startsWith('-')).join(' ')
    const target = resolvePath(this.cwd, path)
    const entries = target === null ? null : await this.ctx.options.volume.list(target)
    if (entries === null) return this.reply(550, 'No such folder.')
    const data = await this.dataLine('Here it comes.')
    if (!data) return
    const lines = entries.map(verb === 'MLSD' ? mlsdLine : verb === 'NLST' ? (e: FtpEntry) => e.name : listLine)
    data.end(lines.map((l) => `${l}\r\n`).join(''))
    await new Promise((resolve) => data.once('close', resolve))
    this.reply(226, 'Done.')
  }

  private async retrieve(arg: string): Promise<void> {
    const target = resolvePath(this.cwd, arg)
    const read = target === null ? null : await this.ctx.options.volume.read(target)
    if (read === null) return this.reply(550, 'No such file.')
    const data = await this.dataLine(`Sending ${read.size} bytes.`)
    if (!data) {
      read.stream.destroy()
      return
    }
    const clock = transferClock(this.ctx.limits.stillMs * SENDER_TIMES)
    clock.start()
    try {
      await Promise.race([pipeline(read.stream, throttle(this.ctx.limits.bytesPerSecond), clock.moved(), data), clock.stopped])
      this.reply(226, 'Sent.')
    } catch (error) {
      // Said before its line ends: the peer looks for a word when it does.
      this.reply(426, error instanceof StoodStill ? error.message : 'The transfer broke off.')
      read.stream.destroy()
      data.destroy()
    } finally {
      clock.end()
    }
  }

  private async store(arg: string): Promise<void> {
    const target = resolvePath(this.cwd, arg)
    if (target === null || target.length === 0) return this.reply(553, 'Not a file name.')
    const write = await this.ctx.options.volume.write(target)
    if (typeof write === 'string') return this.reply(553, write)
    const data = await this.dataLine('Send it.')
    if (!data) {
      await write.discard()
      return
    }
    const clock = transferClock(this.ctx.limits.stillMs)
    clock.start()
    try {
      await Promise.race([pipeline(data, clock.moved(), capped(this.ctx.limits.maxFileBytes), throttle(this.ctx.limits.bytesPerSecond), write.stream), clock.stopped])
      const kept = await write.commit()
      this.reply(226, kept)
    } catch (error) {
      data.destroy()
      await write.discard()
      if (error instanceof TooBig) this.reply(552, error.message)
      else this.reply(426, error instanceof StoodStill ? error.message : 'The transfer broke off; nothing was kept.')
    } finally {
      clock.end()
    }
  }
}
