import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'

/**
 * WHO IS CALLING THE FORWARDER (forward.ts). The forwarder puts the owner's key for
 * another computer's Magpie on every request, so it serves only THIS computer's Magpie:
 * a connection is answered only when the process at its other end runs as this user and
 * its executable, as the kernel names it (never argv[0], which any program sets), is the
 * magpie binary by device and inode (the app's gateway, or its CLI listing a new
 * provider's models). Anything that cannot be read is refused (fail closed).
 *
 * DEFENCE IN DEPTH, NOT THE BOUNDARY: Magpie on loopback answers any local process with no
 * key (0.1.3935), and would relay its request to a Remote magpie provider itself. What
 * holds another computer's spend is the cap on the key that computer gave (serve.ts).
 */

/** The tools, by absolute path: a PATH entry must not decide who is let in. */
const LSOF = '/usr/sbin/lsof'
const PS = '/bin/ps'
const SS = ['/usr/bin/ss', '/bin/ss', '/usr/sbin/ss', '/sbin/ss'].find((p) => existsSync(p)) ?? '/usr/bin/ss'

/**
 * THE QUESTION WAS NOT ANSWERED: the tool ran out of time or would not start. That is not
 * "another program". Read as one, it was a 403, which Claude takes for a lost sign-in and
 * stops on (owner 12-25: a subagent ended at load 126, with this computer's own Magpie at
 * the other end). Still nothing is let through: the forwarder answers "ask again".
 */
export class CallerUnread extends Error {}

/** A first look, and a second one with time for a machine that is paging. */
const LOOKS_MS = [3_000, 15_000] as const

export const runWithin =
  (timeoutMs: number) =>
  (bin: string, args: string[]): Promise<string | null> =>
    new Promise((resolve, reject) => {
      execFile(bin, args, { timeout: timeoutMs }, (error, stdout) => {
        if (error === null) return resolve(String(stdout))
        // An exit code is the tool's own answer (lsof leaves with 1 when it finds nothing).
        if (typeof error.code === 'number' && error.killed !== true) return resolve(null)
        reject(new CallerUnread(`${bin} ${error.killed === true ? `gave no answer in ${timeoutMs} ms` : `did not run: ${String(error.code)}`}`))
      })
    })
type Run = ReturnType<typeof runWithin>

/** `lsof -nP -iTCP@127.0.0.1:<port> -sTCP:ESTABLISHED -Fp` lines: `p<pid>`. */
export function parseLsofPids(text: string): number[] {
  return [...new Set(text.split('\n').flatMap((line) => (/^p\d+$/.test(line.trim()) ? [Number(line.trim().slice(1))] : [])))]
}

/** `ss -Htnp` lines whose local address is 127.0.0.1:<port>: the pids that own them. */
export function parseSsPids(text: string, port: number): number[] {
  const pids: number[] = []
  for (const line of text.split('\n')) {
    const cells = line.trim().split(/\s+/)
    if (cells.length < 5 || cells[3] !== `127.0.0.1:${port}`) continue
    pids.push(...[...line.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1])))
  }
  return [...new Set(pids)]
}

/** The pids holding the client end of a loopback connection from `clientPort`, or null when unreadable. */
async function clientPids(clientPort: number, run: Run): Promise<number[] | null> {
  if (process.platform === 'linux') {
    const out = await run(SS, ['-Htnp', `sport = :${clientPort}`])
    return out === null ? null : parseSsPids(out, clientPort)
  }
  const out = await run(LSOF, ['-nP', `-iTCP@127.0.0.1:${clientPort}`, '-sTCP:ESTABLISHED', '-Fp'])
  return out === null ? null : parseLsofPids(out).filter((pid) => pid !== process.pid)
}

interface ProcessFacts {
  readonly uid: number
  /** The executable's device and inode, as the kernel has it mapped. */
  readonly exe: string
}

const fileId = (file: string): string | null => {
  try {
    const s = statSync(file)
    return `${s.dev}:${s.ino}`
  } catch {
    return null
  }
}

/** `lsof -a -p <pid> -d txt -Fn`: the first text mapping is the executable the kernel loaded. */
export function parseLsofExe(text: string): string | null {
  const lines = text.split('\n').map((l) => l.trim())
  const at = lines.findIndex((l) => l === 'ftxt')
  const name = at >= 0 ? lines.slice(at + 1).find((l) => l.startsWith('n')) : undefined
  return name === undefined || !name.startsWith('n/') ? null : name.slice(1)
}

async function facts(pid: number, run: Run): Promise<ProcessFacts | null> {
  try {
    if (process.platform === 'linux') {
      const exe = fileId(`/proc/${pid}/exe`)
      return exe === null ? null : { uid: statSync(`/proc/${pid}`).uid, exe }
    }
    const uid = (await run(PS, ['-o', 'uid=', '-p', String(pid)]))?.trim() ?? ''
    const path = parseLsofExe((await run(LSOF, ['-a', '-p', String(pid), '-d', 'txt', '-Fn'])) ?? '')
    const exe = path === null ? null : fileId(path)
    return /^\d+$/.test(uid) && exe !== null ? { uid: Number(uid), exe } : null
  } catch (error) {
    if (error instanceof CallerUnread) throw error
    return null
  }
}

/** Is the process at the far end of this loopback connection this user's magpie? Throws CallerUnread when nobody could say. */
export async function callerIsMagpie(clientPort: number, magpieBin: string | null, looks: readonly Run[] = LOOKS_MS.map(runWithin)): Promise<boolean> {
  if (magpieBin === null || typeof process.getuid !== 'function') return false
  const want = fileId(magpieBin)
  if (want === null) return false
  let unread: unknown = new CallerUnread('nobody was asked')
  for (const run of looks) {
    try {
      const pids = await clientPids(clientPort, run)
      if (pids === null || pids.length !== 1) return false
      const f = await facts(pids[0], run)
      return f !== null && f.uid === process.getuid() && f.exe === want
    } catch (error) {
      if (!(error instanceof CallerUnread)) throw error
      unread = error
    }
  }
  throw unread
}
