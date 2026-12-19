import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'

/**
 * TERMINALS FROM AN EARLIER LOGIN (owner, 2026-11-01).
 *
 * Every Cookrew terminal is a child of the detached herdr server, which
 * outlives Cookrew on purpose (herdr-host-multiplexer.ts · spawnHerdrServer) —
 * and so can outlive the macOS login it was started in. After a logout, or a
 * WindowServer crash, its panes sit in that login's dead Mach bootstrap
 * namespace: nothing reaches launchd's services, so no host name resolves
 * (curl, aws, npm: "could not resolve host"), launchctl answers 141 and `open`
 * fails, while the same command works in a terminal opened since. Measured:
 * aws_mfa_refresh said "No MFA device found" in Cookrew and worked in iTerm.
 *
 * It cannot be repaired from inside: a pane cannot join the new login. The fix
 * is restarting herdr in this login, which closes every terminal — the owner's
 * call. This only finds it out, so the app can say so: the server started
 * before this login's loginwindow.
 */

export interface PsRow {
  pid: number
  ppid: number
  uid: number
  startedAt: number
  args: string
}

export interface TerminalSession {
  /** The herdr server predates this login: its terminals cannot resolve names or open apps. */
  stale: boolean
  serverPid: number | null
  serverStartedAt: number | null
  loginAt: number | null
}

/** The ps line this reads: `ps -axo pid=,ppid=,uid=,lstart=,args=`. */
export const PS_ARGS = ['-axo', 'pid=,ppid=,uid=,lstart=,args=']

/** One row per process; lstart is five words ("Sun Nov  1 13:30:29 2026"), local time. */
export function parsePs(out: string): PsRow[] {
  const rows: PsRow[] = []
  for (const line of out.split('\n')) {
    const words = line.trim().split(/\s+/)
    if (words.length < 9) continue
    const [pid, ppid, uid] = words.slice(0, 3).map(Number)
    const startedAt = Date.parse(words.slice(3, 8).join(' '))
    if (![pid, ppid, uid, startedAt].every(Number.isFinite)) continue
    const args = line.trim().replace(/^(\S+\s+){8}/, '')
    rows.push({ pid, ppid, uid, startedAt, args })
  }
  return rows
}

/** The server (`herdr server`, or one a live handoff started: `herdr server --handoff-import …`), not herdr's attach clients. */
const HERDR_SERVER = /(?:^|\/)herdr server(?:$|\s)/
const LOGINWINDOW = /\/loginwindow\.app\//
/** ps gives whole seconds; the socket is made a moment after the process starts. */
const SOCKET_SLACK_MS = 3_000

/**
 * Cookrew's own server is the one whose socket was made as it started
 * (12-18: a server cookrewd starts has cookrewd as its parent, not launchd,
 * and another herdr session's server must not count). `socketBornAt`
 * undefined: no socket was read, the oldest server counts; null: there is no
 * socket, so no server of Cookrew's.
 */
export function terminalSessionOf(rows: readonly PsRow[], uid: number, socketBornAt?: number | null): TerminalSession {
  const mine = rows.filter((row) => row.uid === uid)
  const servers = mine.filter((row) => HERDR_SERVER.test(row.args))
  const server =
    socketBornAt === null
      ? null
      : socketBornAt === undefined
        ? ([...servers].sort((a, b) => a.startedAt - b.startedAt)[0] ?? null)
        : (servers
            .filter((row) => Math.abs(row.startedAt - socketBornAt) <= SOCKET_SLACK_MS)
            .sort((a, b) => Math.abs(a.startedAt - socketBornAt) - Math.abs(b.startedAt - socketBornAt))[0] ?? null)
  // This login is the user's newest loginwindow.
  const login = mine.filter((row) => LOGINWINDOW.test(row.args)).sort((a, b) => b.startedAt - a.startedAt)[0] ?? null
  return {
    stale: server !== null && login !== null && server.startedAt < login.startedAt,
    serverPid: server?.pid ?? null,
    serverStartedAt: server?.startedAt ?? null,
    loginAt: login?.startedAt ?? null
  }
}

/** Read at most once a minute: one ps, never on a hot path. */
const CACHE_MS = 60_000
let cached: { at: number; value: Promise<TerminalSession> } | null = null

const NOTHING: TerminalSession = { stale: false, serverPid: null, serverStartedAt: null, loginAt: null }

/** When the socket at `socketPath` was made; null when there is none. */
function bornAt(socketPath: string | null): number | null | undefined {
  if (socketPath === null) return undefined
  try {
    return statSync(socketPath).birthtimeMs
  } catch {
    return null
  }
}

/** `socketPath`: Cookrew's herdr socket, which names its server (terminalSessionOf). */
export function readTerminalSession(socketPath: string | null = null, now = Date.now()): Promise<TerminalSession> {
  if (process.platform !== 'darwin' || typeof process.getuid !== 'function') return Promise.resolve(NOTHING)
  if (cached && now - cached.at < CACHE_MS) return cached.value
  const uid = process.getuid()
  const value = new Promise<TerminalSession>((resolve) => {
    execFile('/bin/ps', PS_ARGS, { maxBuffer: 8 * 1024 * 1024, timeout: 5000 }, (error, stdout) => {
      // A failed read says nothing is wrong rather than guessing that something is.
      resolve(error ? NOTHING : terminalSessionOf(parsePs(stdout), uid, bornAt(socketPath)))
    })
  })
  cached = { at: now, value }
  return value
}

/** The next read asks ps again: the server was just stopped. */
export function forgetTerminalSession(): void {
  cached = null
}
