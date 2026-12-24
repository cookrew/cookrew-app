/**
 * WHAT A PANE'S PROCESSES HOLD OPEN, read beside the main thread.
 *
 * A pid-held harness (codex, agy, devin, the hosted agents) is bound to its
 * session by the file its process holds. The resolvers ask one question at a
 * time (this pid's children, that pid's files) and their default readers answer
 * each with a child process the daemon WAITS for: a pgrep per process and an
 * lsof per process, about 150 ms in which no phone and no desktop was answered.
 *
 * This reads the whole answer first, with one ps and one lsof that nothing waits
 * on, and hands the resolvers readers over it. Their rules do not change.
 */
import { execFile } from 'node:child_process'
import type { OpenFilesReader } from './codex-bind'
import { processTree, type ChildPids } from './devin-bind'

export interface HeldProbe {
  readonly files: OpenFilesReader
  readonly children: ChildPids
}

/** A command's stdout; '' when it could not run. lsof exits 1 when one of its pids is gone, with the rest printed. */
export type ReadCommand = (command: string, args: readonly string[]) => Promise<string>

const PROBE_TIMEOUT_MS = 4_000
const PROBE_MAX_BYTES = 16 * 1024 * 1024

const readCommand: ReadCommand = (command, args) =>
  new Promise((resolve) => {
    execFile(command, [...args], { timeout: PROBE_TIMEOUT_MS, maxBuffer: PROBE_MAX_BYTES, encoding: 'utf8' }, (_error, stdout) =>
      resolve(stdout ?? '')
    )
  })

/** `ps -axo pid=,ppid=` as parent → children. */
export function childrenFromPs(output: string): ChildPids {
  const byParent = new Map<number, number[]>()
  for (const line of output.split('\n')) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number)
    if (!Number.isInteger(pid) || !Number.isInteger(parent) || pid <= 0) continue
    byParent.set(parent, [...(byParent.get(parent) ?? []), pid])
  }
  return (pid) => byParent.get(pid) ?? []
}

/** `lsof -Fpn` output as pid → open paths: a `p` line opens a process, each `n` line is one of its files. */
export function filesFromLsof(output: string): OpenFilesReader {
  const byPid = new Map<number, string[]>()
  let files: string[] = []
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) {
      files = []
      byPid.set(Number(line.slice(1)), files)
    } else if (line.startsWith('n')) files.push(line.slice(1))
  }
  return (pid) => byPid.get(pid) ?? []
}

/** Null for no process to ask about. Never throws: a tool that fails reads as "holds nothing", as the sync readers do. */
export async function probeHeld(pid: number | null, read: ReadCommand = readCommand): Promise<HeldProbe | null> {
  if (pid === null || !Number.isFinite(pid) || pid <= 0) return null
  const children = childrenFromPs(await read('ps', ['-axo', 'pid=,ppid=']))
  // -nP: no host or port names are looked up, which nobody here reads and which can wait on DNS.
  const files = filesFromLsof(await read('lsof', ['-nP', '-Fpn', '-p', processTree(pid, children).join(',')]))
  return { files, children }
}
