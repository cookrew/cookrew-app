import { createHash, randomUUID, X509Certificate } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { activeBrowserTab, type CanvasNode } from '../../shared/model'
import type { Fields } from '../../shared/seal2/frames'
import type { Seal2Stream } from '../../shared/seal2/stream'
import type { SealStreamHandler } from '../canvas-seal-terminus'
import { ensureCert } from '../cert'
import { FTP_PORT } from '../mobile-ports'
import { isFileCard, storeFile, type KeptFileArtifact, type StoredFile } from '../file-artifacts'
import { artifactsVolume } from './artifacts-volume'
import { ftpGet, ftpPut, type FtpTarget } from './ftp-client'
import { ftpCredential, renewFtpCredential, type FtpCredential } from './ftp-credential'
import { startFtpServer, type FtpServer } from './ftp-server'
import { ftpTunnelHandler, openFtpForward, type FtpForward } from './ftp-tunnel'

/**
 * THIS MACHINE'S FTP (owner 12-10): the door (ftp-server.ts) on loopback, its
 * account (ftp-credential.ts), the sealed tunnel's far end (ftp-tunnel.ts),
 * forwards to the account's other machines, and the two things the app and
 * `cookrew ftp` do with them: send a file there, fetch one from there into
 * this machine's artifacts.
 *
 * Bound to 127.0.0.1 only. Another machine never dials it: it comes in as a
 * sealed stream from a machine of this account and is handed to the server in
 * process. A LAN or the internet has no way in.
 */

const LOOPBACK = '127.0.0.1'

export interface FtpMachine {
  readonly id: string
  readonly name: string
}

export interface FtpDoorDeps {
  /** This instance's state root (cookrewHome). */
  readonly home: string
  readonly storeDir: string
  readonly workspaces: () => readonly { readonly id: string; readonly slug: string }[]
  readonly focusedId: () => string
  readonly nodes: (workspaceId: string) => readonly CanvasNode[]
  /** A stored file as a card in a workspace (null: the one in front). */
  readonly keep: (workspaceId: string | null, stored: StoredFile) => KeptFileArtifact
  openStream(peer: string, kind: string, fields: Fields): Promise<Seal2Stream>
  /** A paired phone's credential as who it names, else null (ftp-tunnel.ts · codePeer). */
  codePeer?(token: string): string | null
  /** The account's other desktops (sandboxes are desktops); null when the account could not be asked. */
  machines(): Promise<readonly FtpMachine[] | null>
  readonly port?: number
  /** FTP_FILE_MAX, lowered by a test. */
  readonly maxFileBytes?: number
  log(line: string): void
}

export interface FtpDoorInfo {
  readonly host: string
  readonly port: number
  readonly user: string
  readonly password: string
  /** curl's --pinnedpubkey for this door's certificate. */
  readonly pin: string
}

export interface FtpDoor {
  start(): Promise<void>
  server(): FtpServer | null
  readonly tunnel: SealStreamHandler
  info(): FtpDoorInfo | null
  renew(): FtpCredential
  machine(named: string): Promise<FtpMachine>
  /** The account's other machines a file can go to. */
  machines(): Promise<readonly FtpMachine[]>
  forward(named: string): Promise<{ readonly machine: FtpMachine; readonly forward: FtpForward }>
  /** Sends a file of this disk (or a file artifact here, by name) to a machine; answers what it kept. */
  send(file: string, named: string, folder?: string): Promise<string>
  /** Fetches a file of a machine into this machine's artifacts. */
  fetch(named: string, remotePath: string, workspaceId: string | null): Promise<KeptFileArtifact>
  close(): Promise<void>
}

/** curl's --pinnedpubkey of a PEM certificate: sha256// and its key's hash, base64. */
export function pinOf(certPem: Buffer): string {
  const spki = new X509Certificate(certPem).publicKey.export({ type: 'spki', format: 'der' })
  return `sha256//${createHash('sha256').update(spki).digest('base64')}`
}

/** A machine of the account by its name (any case), its id, or the start of either when only one fits. */
export function machineNamed(machines: readonly FtpMachine[], named: string): FtpMachine {
  const wanted = named.trim().toLowerCase()
  const exact = machines.find((m) => m.name.toLowerCase() === wanted || m.id.toLowerCase() === wanted)
  if (exact) return exact
  const starts = machines.filter((m) => m.name.toLowerCase().startsWith(wanted) || m.id.toLowerCase().startsWith(wanted))
  if (starts.length === 1) return starts[0]
  const names = machines.map((m) => m.name).join(', ') || 'none'
  throw new Error(starts.length > 1 ? `"${named}" fits more than one machine: ${starts.map((m) => m.name).join(', ')}.` : `No machine of this account is called "${named}". Machines: ${names}.`)
}

export function createFtpDoor(deps: FtpDoorDeps): FtpDoor {
  let server: FtpServer | null = null
  let tls: { key: Buffer; cert: Buffer } | null = null
  const forwards = new Map<string, FtpForward>()
  const credential = (): FtpCredential => ftpCredential(deps.home)
  const volume = artifactsVolume({
    storeDir: deps.storeDir,
    workspaces: deps.workspaces,
    focusedId: deps.focusedId,
    nodes: deps.nodes,
    keep: (workspaceId, stored) => deps.keep(workspaceId, stored)
  })

  const machine = async (named: string): Promise<FtpMachine> => {
    const machines = await deps.machines()
    if (machines === null) throw new Error('The account could not be asked for its machines; try again in a moment.')
    return machineNamed(machines, named)
  }

  const forward = async (named: string): Promise<{ machine: FtpMachine; forward: FtpForward }> => {
    const found = await machine(named)
    const held = forwards.get(found.id)
    if (held?.isOpen()) return { machine: found, forward: held }
    const made = await openFtpForward({ peer: found.id, openStream: deps.openStream, log: deps.log })
    forwards.set(found.id, made)
    return { machine: found, forward: made }
  }

  const targetOf = (f: FtpForward): FtpTarget => ({ host: LOOPBACK, port: f.port, user: f.user, password: f.password, timeoutMs: 120_000 })

  /** A file of this disk, or the bytes of a file artifact in the workspace in front, by its name. */
  const localFile = async (file: string): Promise<{ path: string; name: string }> => {
    if (path.isAbsolute(file)) {
      const facts = await stat(file).catch(() => null)
      if (!facts?.isFile()) throw new Error(`No file at ${file}.`)
      return { path: file, name: path.basename(file) }
    }
    const card = deps.nodes(deps.focusedId()).find((n) => isFileCard(n) && n.file.name === file)
    if (!card || card.kind !== 'browser') throw new Error(`"${file}" is not a file artifact here, nor a path.`)
    return { path: fileURLToPath(activeBrowserTab(card).url), name: file }
  }

  return {
    async start() {
      const made = ensureCert({ ips: [LOOPBACK], dnsNames: ['localhost'] }, path.join(deps.home, 'ftp-certs'))
      if (made === null) throw new Error('No certificate for the FTP door.')
      tls = made
      const options = { host: LOOPBACK, tls: made, user: credential().user, password: () => credential().password, volume, log: deps.log }
      try {
        server = await startFtpServer({ ...options, port: deps.port ?? FTP_PORT })
      } catch {
        // Another Cookrew (the side copy) holds the port: any free one.
        server = await startFtpServer({ ...options, port: 0 })
      }
      deps.log(`ftp: listening on ${LOOPBACK}:${server.port} (FTPS only)`)
    },
    server: () => server,
    tunnel: ftpTunnelHandler({ server: () => server, log: deps.log, ...(deps.codePeer ? { codePeer: deps.codePeer } : {}) }),
    info() {
      if (server === null || tls === null) return null
      const { user, password } = credential()
      return { host: LOOPBACK, port: server.port, user, password, pin: pinOf(tls.cert) }
    },
    renew: () => renewFtpCredential(deps.home),
    machine,
    machines: async () => {
      const machines = await deps.machines()
      if (machines === null) throw new Error('The account could not be asked for its machines; try again in a moment.')
      return machines
    },
    forward,
    async send(file, named, folder) {
      const local = await localFile(file)
      const { forward: f } = await forward(named)
      const where = folder ? `/${folder.replace(/^\/+|\/+$/g, '')}/${local.name}` : `/${local.name}`
      return ftpPut(targetOf(f), where, createReadStream(local.path))
    },
    async fetch(named, remotePath, workspaceId) {
      const { forward: f } = await forward(named)
      const incoming = path.join(deps.storeDir, '.incoming')
      await mkdir(incoming, { recursive: true })
      const tmp = path.join(incoming, `${randomUUID()}.part`)
      try {
        await ftpGet(targetOf(f), remotePath, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }), deps.maxFileBytes)
        return deps.keep(workspaceId, await storeFile(deps.storeDir, tmp, path.posix.basename(remotePath)))
      } finally {
        await rm(tmp, { force: true })
      }
    },
    async close() {
      for (const f of forwards.values()) f.close()
      forwards.clear()
      await server?.close()
      server = null
    }
  }
}
