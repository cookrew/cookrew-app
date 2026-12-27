import { randomBytes } from 'node:crypto'
import net from 'node:net'
import { Duplex } from 'node:stream'
import type { Fields } from '../../shared/seal2/frames'
import { ABORT } from '../../shared/seal2/spec'
import type { Seal2Stream } from '../../shared/seal2/stream'
import type { SealStreamHandler } from '../canvas-seal-terminus'
import type { DataOffer, DataPorts, FtpServer } from './ftp-server'

/**
 * FTP BETWEEN TWO MACHINES OF THE ACCOUNT, SEALED (owner 12-10; sealed-only
 * ruling 12-08: nothing in the clear over the relay).
 *
 * A cloud sandbox has no address the Mac can dial, and a Mac none a sandbox
 * can: the account relay is the only way between them, and only sealed. So
 * an FTP line between them is a cookrew-seal/2 stream of kind "ftp"
 * (seal-peers.ts · openStream), and the FTP server at the far end is handed
 * it in-process (ftp-server.ts · accept) — the stream never dials a port
 * there, so it reaches the FTP door and nothing else on that machine.
 *
 *   THE FORWARD (this end). `openFtpForward` listens on loopback: one control
 *   port, a few data ports. A client here (lftp, curl, the app's own) logs in
 *   to 127.0.0.1:<control> with the forward's own password, made here and
 *   sent only inside the sealed stream. Each TCP line becomes one sealed
 *   stream: role "control", or role "data" naming its port.
 *
 *   THE FAR END. `ftpTunnelHandler` takes streams from DEVICE-mode peers only
 *   (a machine of this account that passed the seal handshake). A control
 *   stream is served as a session whose passive offers are the forward's own
 *   data ports (the control line is TLS end to end, so its EPSV reply cannot
 *   be rewritten on the way); a data stream goes to the session waiting on
 *   its port. The forward's password logs in that session alone.
 *
 * TLS stays end to end inside the seal: FTPS between the client and the far
 * server, the seal between the machines.
 */

export const FTP_SEAL_KIND = 'ftp'

const FORWARD_ID = /^[A-Za-z0-9_-]{8,64}$/
const MAX_DATA_PORTS = 8

/**
 * A sealed stream as a Node duplex. Not Duplex.fromWeb: under TLS a large
 * write through it stalled for good (a 1 MB upload never finished). Here a
 * read pulls one chunk at a time and a write waits until the seal took it.
 */
export function duplexOf(stream: Seal2Stream): Duplex {
  const reader = stream.readable.getReader()
  const writer = stream.writable.getWriter()
  let reading = false
  return new Duplex({
    read() {
      if (reading) return
      reading = true
      const pull = (): void => {
        reader.read().then(
          ({ done, value }) => {
            if (done) {
              reading = false
              this.push(null)
              return
            }
            if (this.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))) pull()
            else reading = false
          },
          (error: unknown) => {
            reading = false
            this.destroy(error instanceof Error ? error : new Error(String(error)))
          }
        )
      }
      pull()
    },
    write(chunk: Buffer, _encoding, done) {
      writer.write(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)).then(() => done(), done)
    },
    final(done) {
      writer.close().then(() => done(), done)
    },
    destroy(error, done) {
      void reader.cancel().catch(() => undefined)
      void writer.abort(error ?? undefined).catch(() => undefined)
      done(error)
    }
  })
}

interface ForwardHeld {
  readonly secret: string
  readonly ports: readonly number[]
  readonly waiting: Map<number, (line: Duplex | null) => void>
  sessions: number
}

/** The forward's data ports, as offers: one waiter per port at a time. */
function forwardPorts(held: ForwardHeld): DataPorts {
  return async (wait) => {
    const port = held.ports.find((p) => !held.waiting.has(p))
    if (port === undefined) throw new Error('Every data port of this forward is in use.')
    let settle: (line: Duplex | null) => void = () => undefined
    const line = new Promise<Duplex | null>((resolve) => (settle = resolve))
    const give = (got: Duplex | null): void => {
      if (held.waiting.get(port) === give) held.waiting.delete(port)
      clearTimeout(timer)
      settle(got)
    }
    const timer = setTimeout(() => give(null), wait)
    held.waiting.set(port, give)
    const offer: DataOffer = { port, host: '127.0.0.1', line, close: () => give(null) }
    return offer
  }
}

function portsOf(raw: string | undefined): number[] | null {
  const ports = (raw ?? '').split(',').map(Number)
  const fine = ports.length > 0 && ports.length <= MAX_DATA_PORTS && ports.every((p) => Number.isInteger(p) && p > 0 && p < 65536)
  return fine ? ports : null
}

export interface FtpTunnelDeps {
  /** The FTP door here, or null when it is not running. */
  server(): FtpServer | null
  /**
   * A phone on this Mac's connect code (code mode) is let in only with the
   * pairing credential its "http" streams carry to the companion (field
   * `token`): who that names (its device, or the global pairing), else null.
   * Absent: code-mode peers are refused, as before.
   */
  codePeer?(token: string): string | null
  log?(line: string): void
}

/** The far end: kind "ftp" of the sealed terminus (canvas-seal-terminus.ts · kinds). */
export function ftpTunnelHandler(deps: FtpTunnelDeps): SealStreamHandler {
  const forwards = new Map<string, ForwardHeld>()
  const log = deps.log ?? ((): void => undefined)
  const codeWho = (token: string | undefined): string | null => {
    if (!deps.codePeer || token === undefined || token === '') return null
    const named = deps.codePeer(token)
    return named === null ? null : `code:${named}`
  }

  return (stream, peer) => {
    const fields: Fields = stream.fields
    // A machine of the account (device mode), or the owner's paired phone on the connect code with its pairing credential.
    const who = peer.mode === 'device' ? `device:${peer.deviceId}` : codeWho(fields.token)
    if (who === null) return stream.abort(ABORT.refused, 'ftp is for this account’s machines and paired phones')
    const server = deps.server()
    if (server === null) return stream.abort(ABORT.refused, 'no ftp door here')
    const id = fields.forward ?? ''
    if (!FORWARD_ID.test(id)) return stream.abort(ABORT.protocol, 'no forward')
    const key = `${who}:${id}`

    if (fields.role === 'control') {
      const secret = fields.secret ?? ''
      const ports = portsOf(fields.ports)
      if (secret.length < 24 || ports === null) return stream.abort(ABORT.protocol, 'bad control')
      const held = forwards.get(key) ?? { secret, ports, waiting: new Map(), sessions: 0 }
      if (held.secret !== secret) return stream.abort(ABORT.refused, 'not this forward')
      forwards.set(key, held)
      held.sessions += 1
      stream.respond(200)
      const line = duplexOf(stream)
      line.on('close', () => {
        held.sessions -= 1
        if (held.sessions <= 0) forwards.delete(key)
      })
      line.on('error', () => line.destroy())
      log(`ftp: a line from ${who}`)
      return server.accept(line, { address: `seal:${who}`, password: secret, data: forwardPorts(held) })
    }

    if (fields.role === 'data') {
      const waiter = forwards.get(key)?.waiting.get(Number(fields.port))
      if (!waiter) return stream.abort(ABORT.refused, 'no transfer waits on that port')
      stream.respond(200)
      const line = duplexOf(stream)
      line.on('error', () => line.destroy())
      return waiter(line)
    }
    return stream.abort(ABORT.protocol, 'no such role')
  }
}

export interface FtpForward {
  readonly peer: string
  /** The control port on 127.0.0.1. */
  readonly port: number
  readonly user: string
  /** This forward's own password: logs in at the far end, nowhere else. */
  readonly password: string
  /** False once closed (by hand, or idle). */
  isOpen(): boolean
  close(): void
}

export interface FtpForwardDeps {
  openStream(peer: string, kind: string, fields: Fields): Promise<Seal2Stream>
  readonly peer: string
  /** How many data ports (transfers at once); 4. */
  readonly dataPorts?: number
  /** Closed after this long with no line through it; 30 minutes. */
  readonly idleMs?: number
  log?(line: string): void
}

function listenLoopback(onLine: (socket: net.Socket) => void): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const server = net.createServer(onLine)
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

/** One TCP line here onto one sealed stream there; either end closing closes both. */
async function carry(socket: net.Socket, open: () => Promise<Seal2Stream>, log: (line: string) => void): Promise<void> {
  // Heard while the sealed stream is still opening: a reset in that wait was an 'error' nobody listened to,
  // and that is an uncaught exception.
  socket.on('error', () => socket.destroy())
  socket.pause()
  try {
    const stream = await open()
    const head = await stream.head
    if (head.status !== 200) throw new Error(`refused (${head.status})`)
    const line = duplexOf(stream)
    const end = (): void => {
      socket.destroy()
      line.destroy()
    }
    line.on('error', end)
    socket.on('error', end)
    line.on('close', () => socket.end())
    socket.on('close', () => line.end())
    socket.pipe(line)
    line.pipe(socket)
    socket.resume()
  } catch (error) {
    log(`ftp forward: ${error instanceof Error ? error.message : String(error)}`)
    socket.destroy()
  }
}

/** A loopback FTP address for a machine of this account, carried sealed. */
export async function openFtpForward(deps: FtpForwardDeps): Promise<FtpForward> {
  const id = randomBytes(12).toString('base64url')
  const password = randomBytes(24).toString('base64url')
  const log = deps.log ?? ((): void => undefined)
  const idleMs = deps.idleMs ?? 30 * 60_000
  const servers: net.Server[] = []
  let lines = 0
  let idle: NodeJS.Timeout | null = null
  let open = true
  const close = (): void => {
    open = false
    if (idle) clearTimeout(idle)
    for (const s of servers) s.close()
  }
  const busy = (socket: net.Socket): void => {
    lines += 1
    if (idle) clearTimeout(idle)
    socket.on('close', () => {
      lines -= 1
      if (lines === 0) {
        idle = setTimeout(close, idleMs)
        idle.unref()
      }
    })
  }

  const dataPorts: number[] = []
  for (let i = 0; i < Math.min(deps.dataPorts ?? 4, MAX_DATA_PORTS); i += 1) {
    let port = 0
    const server = await listenLoopback((socket) => {
      busy(socket)
      void carry(socket, () => deps.openStream(deps.peer, FTP_SEAL_KIND, { forward: id, role: 'data', port: String(port) }), log)
    })
    port = (server.address() as net.AddressInfo).port
    servers.push(server)
    dataPorts.push(port)
  }
  const control = await listenLoopback((socket) => {
    busy(socket)
    void carry(socket, () => deps.openStream(deps.peer, FTP_SEAL_KIND, { forward: id, role: 'control', secret: password, ports: dataPorts.join(',') }), log)
  })
  servers.push(control)
  idle = setTimeout(close, idleMs)
  idle.unref()
  return { peer: deps.peer, port: (control.address() as net.AddressInfo).port, user: 'cookrew', password, isOpen: () => open, close }
}
