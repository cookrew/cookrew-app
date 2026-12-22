/**
 * THE SINGLE-INSTANCE LOCK ON WINDOWS: a plain file, `<userData>/SingletonLock`,
 * holding the daemon's pid.
 *
 * Elsewhere the lock is Chromium's own form, a symbolic link (electron-shim.ts ·
 * takeSingletonLock). Windows lets only an elevated process, or one under
 * Developer Mode, make a link: on a person's own account it failed with EPERM,
 * cookrewd took that for another instance and exited 1, and the app opened on
 * "Cookrew stopped" with Quit as the one way out. CI runs elevated and never
 * saw it. Chromium keeps no such link on Windows, so there is no form to share.
 *
 * The app ends its daemon with its job (native/core/daemon/owner_windows.go), so
 * a lock is often left behind, and Windows hands a freed pid out again soon: a
 * live pid holds the lock only while it runs this same runtime.
 */
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, readlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export interface WindowsLockPorts {
  readonly pid: number
  readonly alive: (pid: number) => boolean
  /** The file name of the program a live pid runs, or null when Windows does not say. */
  readonly imageOf: (pid: number) => string | null
  /** This daemon's own program (cookrewd.exe). */
  readonly image: string
}

const TASKLIST_MS = 5_000

/** The program name in tasklist's CSV answer for pid; null when it lists no such process. */
export function imageInTasklist(csv: string, pid: number): string | null {
  for (const line of csv.split(/\r?\n/)) {
    const row = /^"([^"]+)","(\d+)"/.exec(line)
    if (row && Number(row[2]) === pid) return row[1]
  }
  return null
}

export function windowsImageOf(pid: number): string | null {
  const tasklist = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tasklist.exe')
  try {
    const csv = execFileSync(tasklist, ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: TASKLIST_MS, windowsHide: true })
    return imageInTasklist(csv, pid)
  } catch (error) {
    console.error('[cookrewd] asking Windows what holds the single-instance lock failed:', error)
    return null
  }
}

/** What the lock says: the file's words, or the link's an elevated 0.8.x left. Null: no lock. */
function lockWords(lock: string): string | null {
  try {
    return lstatSync(lock).isSymbolicLink() ? readlinkSync(lock) : readFileSync(lock, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** The pid in `<pid>` or the link's `<host>-<pid>`; null for anything else. */
function pidIn(words: string): number | null {
  const digits = /(?:^|-)(\d+)\s*$/.exec(words)
  const pid = digits ? Number(digits[1]) : 0
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null
}

function heldByAnother(holder: number, ports: WindowsLockPorts): boolean {
  if (!ports.alive(holder)) return false
  const image = ports.imageOf(holder)
  // Not told: held, for two daemons on one userData lose more than a refused start.
  return image === null || image.toLowerCase() === ports.image.toLowerCase()
}

/** Takes the lock in userData, or says false: another live daemon holds it. */
export function takeWindowsLock(userData: string, ports: WindowsLockPorts): boolean {
  const lock = path.join(userData, 'SingletonLock')
  try {
    mkdirSync(userData, { recursive: true })
    const words = lockWords(lock)
    if (words !== null) {
      const holder = pidIn(words)
      if (holder !== null && holder !== ports.pid && heldByAnother(holder, ports)) return false
      unlinkSync(lock) // a lock its process left behind
    }
    // wx: of two that start at once, one makes the file and the other is told it exists.
    writeFileSync(lock, String(ports.pid), { flag: 'wx' })
    return true
  } catch (error) {
    console.error('[cookrewd] taking the single-instance lock failed:', error)
    return false
  }
}

/** Lets the lock go, while it is still this process's. */
export function dropWindowsLock(userData: string, pid: number): void {
  const lock = path.join(userData, 'SingletonLock')
  try {
    if (lockWords(lock) === String(pid)) unlinkSync(lock)
  } catch {
    // already gone
  }
}
