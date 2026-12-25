// CAN THIS CARD START, AND IF IT DIED, WHY.
//
// A pane that cannot start used to be found out by starting it: tmux takes the
// pane with the failed command, the card reads "process exited", and the reason
// is nowhere. Under herdr a `cd` that fails is worse, because the agent starts
// anyway, in whatever folder the pane had. So what can be known beforehand is
// asked beforehand, against the very PATH the pane will export.
//
// False alarms cost more here than silence: a card that would have run and was
// refused is a new bug. So anything this cannot read for certain, shell syntax
// above all, is left to run and report for itself.

import { execFileSync } from 'node:child_process'
import { accessSync, constants, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { LaunchFailure } from '../shared/launch-failure'
import { isBroadFolder } from './claude-trust'
import { oncePerStretch } from './one-stretch'

/** How long after a start an exit counts as the start failing. */
export const LAUNCH_WINDOW_MS = 20_000

const LAST_LINES = 6
const LINE_MAX = 200
/** Anything a shell would read as more than a plain word. */
const SHELL_SYNTAX = /[\s'"`$&|;<>()*?[\]{}\\~#]/
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
/** What the multiplexer says about the pane, never what the pane said. */
const MUX_LINE = /^(\[exited\]|\[detached.*\]|Pane is dead\b.*)$/
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\^_])/g

/** The program a command line starts, or null when it takes a shell to say. */
export function commandWord(command: string): string | null {
  const words = command.trim().split(/\s+/).filter((word) => word.length > 0)
  const first = words.find((word) => !ASSIGNMENT.test(word))
  if (first === undefined) return null
  if (command.includes('&&') || command.includes('||') || command.includes(';') || command.includes('|')) return null
  return SHELL_SYNTAX.test(first) ? null : first
}

/** A stat that failed for a reason other than the path not being there says nothing about it. */
const certainlyAbsent = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * Is it a program? Null when this cannot tell. Inside a stretch (one-stretch.ts)
 * a file is looked at once: every card's search walks the same PATH folders.
 */
const isExecutableFile = oncePerStretch(
  (file: string): boolean | null => {
    try {
      if (!statSync(file).isFile()) return false
    } catch (error) {
      return certainlyAbsent(error) ? false : null
    }
    try {
      accessSync(file, constants.X_OK)
      return true
    } catch {
      return false
    }
  },
  (file) => file
)

/**
 * The files a command word can be. Windows runs `claude` as claude.cmd or
 * claude.exe, by PATHEXT, and has no execute bit to tell a script from a
 * program; elsewhere the word is the file.
 */
function runnableFiles(file: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'win32' || path.extname(file) !== '') return [file]
  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((ext) => ext.length > 0)
  return [file, ...extensions.map((ext) => `${file}${ext.toLowerCase()}`)]
}

/** A PATH's directories, split the way this OS writes PATH: ':' here, ';' on Windows, whose dirs hold a ':' of their own. */
const searchDirs = (searchPath: string): string[] => searchPath.split(path.delimiter).filter((dir) => dir.length > 0)

/** Not certainly absent: some file the word can be might be there. */
const mayRun = (file: string): boolean => runnableFiles(file).some((candidate) => isExecutableFile(candidate) !== false)

/** Certainly there and runnable. */
const surelyRuns = (file: string): boolean => runnableFiles(file).some((candidate) => isExecutableFile(candidate) === true)

/**
 * False only when it certainly is not there: a folder it may not read could hold
 * it. Inside a stretch (one-stretch.ts) the PATH is walked once for a word asked
 * from the same folder, which a relative PATH entry is read from: a sweep walked
 * it again for every card.
 */
const resolves = oncePerStretch(
  (word: string, cwd: string, searchPath: string): boolean => {
    if (word.includes('/')) return mayRun(path.resolve(cwd, word))
    return searchDirs(searchPath).some((dir) => mayRun(path.join(path.resolve(cwd, dir), word)))
  },
  (word, cwd, searchPath) => `${word}\0${cwd}\0${searchPath}`
)

/**
 * Is the program SEEN here? The other way round from `resolves`, for a card nobody
 * asked for: a dir this user may not read proves nothing, and neither does a
 * command that takes a shell to say.
 */
export function toolSeen(command: string, cwd: string, searchPath: string): boolean {
  const word = commandWord(command)
  if (word === null) return false
  if (word.includes('/')) return surelyRuns(path.resolve(cwd, word))
  return searchDirs(searchPath).some((dir) => surelyRuns(path.join(path.resolve(cwd, dir), word)))
}

const failure = (over: Pick<LaunchFailure, 'kind' | 'why' | 'fix'> & Partial<LaunchFailure>): LaunchFailure => ({
  blocked: true,
  exitCode: null,
  lastLines: [],
  at: Date.now(),
  ...over
})

/** What a stat says is at a card's folder; `unsaid` when it failed for a reason that proves nothing. */
type FolderAt = 'folder' | 'file' | 'absent' | 'unsaid'

/** Asked once in a stretch (one-stretch.ts): many cards of a workspace start in the same folder. */
const folderAt = oncePerStretch(
  (cwd: string): FolderAt => {
    try {
      return statSync(cwd).isDirectory() ? 'folder' : 'file'
    } catch (error) {
      return certainlyAbsent(error) ? 'absent' : 'unsaid'
    }
  },
  (cwd) => cwd
)

export function folderFailure(cwd: string): LaunchFailure | null {
  const at = folderAt(cwd)
  if (at === 'file') {
    return failure({
      kind: 'folder-not-directory',
      why: `${cwd} is a file, not a folder.`,
      fix: 'Point this workspace at a folder, then send again.'
    })
  }
  if (at === 'absent') {
    return failure({
      kind: 'folder-missing',
      why: `The folder ${cwd} does not exist.`,
      fix: 'Create or restore it, then send again.'
    })
  }
  return null
}

/** How a broad folder reads in a sentence (claude-trust.ts · isBroadFolder). */
function broadName(dir: string, home: string): string {
  if (dir === home) return 'your home folder'
  return dir === path.parse(dir).root ? 'the top of the disk' : 'a folder above your home'
}

/**
 * A Claude card whose folder nobody trusted: Claude would open on "Is this a
 * project you trust?", and a card nobody types into would sit there. Said on the
 * card instead, with the two answers that work.
 */
export function untrustedFolderFailure(dir: string, home: string, cardName: string): LaunchFailure {
  const where = isBroadFolder(dir, home) ? `${dir}, ${broadName(dir, home)}` : dir
  return failure({
    kind: 'folder-untrusted',
    why: `Claude asks before it works in ${where}, and Cookrew does not answer that for you.`,
    fix: `Trust it once (Trust this folder, or: cookrew trust "${cardName}"), or give this workspace a project folder. Then send again.`
  })
}

export interface LaunchCheck {
  cwd: string
  command: string
  /** The PATH the pane will export. */
  path: string
  /** False when that PATH is not the one the command will see (the direct backend's login shell). */
  checkCommand: boolean
  /** How to install a harness, when this app knows. */
  installLine: (word: string) => string | null
}

/** A fix nobody can type is no fix: `npm i -g …` on a box with no npm (box round 3). */
function runnableLine(line: string | null, check: LaunchCheck): string | null {
  // Its first word, not commandWord: a curl line is a pipe, and the pipe is ours.
  const tool = line?.trim().split(/\s+/)[0]
  return tool && resolves(tool, check.cwd, check.path) ? line : null
}

/** What stops this card starting, or null. Only what is certain. */
export function launchBlock(check: LaunchCheck): LaunchFailure | null {
  const folder = folderFailure(check.cwd)
  if (folder) return folder
  if (!check.checkCommand) return null
  const word = commandWord(check.command)
  if (word === null || resolves(word, check.cwd, check.path)) return null
  const install = runnableLine(check.installLine(path.basename(word)), check)
  return failure({
    kind: 'command-missing',
    exitCode: 127,
    why: `Command not found: ${word}.`,
    fix: install ? `Install it (${install}) or add it to PATH, then send again.` : `Install ${word} or add it to PATH, then send again.`
  })
}

/**
 * Does a recorded block still stand? Only its cause lifts it: a husk has a pane
 * listed, so "nothing stops it now" cannot be read off the pane.
 */
export function blockStands(known: LaunchFailure | null | undefined, cause: LaunchFailure | null): boolean {
  return known?.blocked === true && cause !== null
}

export interface ExitFacts {
  /** What to call it: the command's word, or the card's name. */
  name: string
  /** It runs a harness, not a login shell. */
  agent: boolean
  /** Null when the backend did not report one. */
  exitCode: number | null
  signal: string | null
  tail: readonly string[]
  ranMs: number
  /** It was running before this attach: its start was not seen, so an early end says nothing of it. */
  reattached: boolean
}

function howItEnded(facts: ExitFacts): string {
  if (facts.signal !== null) return ` (signal ${facts.signal})`
  return facts.exitCode === null ? '' : ` (exit ${facts.exitCode})`
}

/** What a process's end says about it, or null when it just ended. */
export function exitFailure(facts: ExitFacts): LaunchFailure | null {
  const early = !facts.reattached && facts.ranMs < LAUNCH_WINDOW_MS
  const errored = facts.signal !== null || (facts.exitCode !== null && facts.exitCode !== 0)
  // A login shell ends with the status of whatever ran last, so only an early
  // error says anything; `exit` typed a minute in is the shell doing its job.
  const failed = facts.agent ? early || errored : early && errored
  if (!failed) return null
  return failure({
    kind: 'exited',
    blocked: false,
    exitCode: facts.exitCode,
    lastLines: facts.tail,
    why: early
      ? `${facts.name} stopped right after it started${howItEnded(facts)}.`
      : `${facts.name} stopped${howItEnded(facts)}.`,
    fix: 'Its last lines are below. Send again to start it again.'
  })
}

/** herdr's words when the computer gives it no pseudo-terminal: ENXIO on macOS, ENOSPC on Linux. */
const NO_TERMINAL = /failed to openpty: Os \{ code: (6|28),/

/**
 * What a failed boot said, without the command that said it: a child's error
 * begins with its whole command line, and a pane's carries the agent's
 * environment. herdr answers with an envelope; its message is the reason.
 */
function bootWords(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  const envelope = text.split('\n').find((line) => line.startsWith('{"error":'))
  if (envelope !== undefined) {
    try {
      const said = (JSON.parse(envelope) as { error?: { message?: unknown } }).error?.message
      if (typeof said === 'string' && said.length > 0) return said
    } catch {
      // Not an envelope after all: said as any other text is.
    }
  }
  if (!text.startsWith('Command failed:')) return text
  return text.split('\n').slice(1).map((line) => line.trim()).filter((line) => line.length > 0).at(-1) ?? 'its terminal could not be made'
}

/** How many terminals this computer allows at once; null where it does not say. */
export function terminalLimit(): number | null {
  try {
    const said =
      process.platform === 'darwin'
        ? execFileSync('/usr/sbin/sysctl', ['-n', 'kern.tty.ptmx_max'], { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] })
        : process.platform === 'linux'
          ? readFileSync('/proc/sys/kernel/pty/max', 'utf8')
          : ''
    const limit = Number.parseInt(said, 10)
    return limit > 0 ? limit : null
  } catch {
    return null
  }
}

/** A card whose terminal could not be brought up at all. Another try can work: nothing here blocks one. */
export function attachFailure(name: string, error: unknown, limit: () => number | null = terminalLimit): LaunchFailure {
  const said = bootWords(error)
  if (NO_TERMINAL.test(said)) {
    const all = limit()
    return failure({
      kind: 'exited',
      blocked: false,
      why: `${name} could not be started: this computer has no terminal left${all === null ? '' : ` (all ${all} are in use)`}.`,
      fix: 'Remove agents you no longer need or close terminal windows, then send again.'
    })
  }
  return failure({ kind: 'exited', blocked: false, why: `${name} could not be started: ${said.replace(/\.$/, '')}.`, fix: 'Send again to start it.' })
}

/** The last lines of raw pane output, as a person would read them. */
export function cleanTail(raw: string): string[] {
  return raw
    .replace(ESCAPES, '')
    .split(/\r?\n|\r/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0 && !MUX_LINE.test(line.trim()))
    .slice(-LAST_LINES)
    .map((line) => line.slice(0, LINE_MAX))
}
