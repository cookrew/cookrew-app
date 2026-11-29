import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'
import { probeStun, type ProbeResult, type ProbeTarget } from './stun'

/**
 * coturn, KEPT RUNNING BY THE RELAY.
 *
 *   SPAWNED with `-c <config>` and nothing else: the config is written 0600
 *   before every start, so a runtime directory that was emptied is refilled,
 *   and the secret is in no argument any `ps` could show.
 *
 *   RESTARTED when it exits, after 1, 2, 4 … 60 s; a run that lasted 60 s
 *   puts the next wait back to 1 s.
 *
 *   ASKED, every 30 s, a STUN binding on loopback. Five unanswered in a row
 *   is FAILED: the relay keeps serving its lines, /v1/turn answers 503 — and
 *   the next answered probe clears it.
 *
 *   STOPPED with SIGTERM, then SIGKILL 5 s later if it is still there.
 *
 * Its output is the relay's log, a line at a time, with the secret redacted
 * should coturn ever print it.
 */

export type TurnState = 'starting' | 'running' | 'backoff' | 'failed' | 'stopped'

export interface TurnExit {
  readonly code: number | null
  readonly signal: string | null
  readonly ranMs: number
  readonly at: number
}

export interface TurnProbe {
  readonly consecutiveFailures: number
  readonly lastOkAt: number | null
  readonly lastRttMs: number | null
  readonly lastError: string | null
}

export interface TurnStatus {
  readonly state: TurnState
  readonly binary: string
  readonly version: string
  readonly pid: number | null
  readonly restarts: number
  readonly lastExit: TurnExit | null
  readonly nextRestartInMs: number | null
  readonly probe: TurnProbe
}

export interface SupervisorTiming {
  readonly firstBackoffMs: number
  readonly maxBackoffMs: number
  /** A run this long resets the backoff. */
  readonly stableMs: number
  readonly firstProbeMs: number
  readonly probeEveryMs: number
  readonly probeTimeoutMs: number
  /** Unanswered probes in a row that make coturn failed. */
  readonly failAfter: number
  readonly killGraceMs: number
}

export const DEFAULT_TIMING: SupervisorTiming = {
  firstBackoffMs: 1_000,
  maxBackoffMs: 60_000,
  stableMs: 60_000,
  firstProbeMs: 1_000,
  probeEveryMs: 30_000,
  probeTimeoutMs: 2_000,
  failAfter: 5,
  killGraceMs: 5_000
}

export interface SupervisorDeps {
  readonly binary: string
  readonly version: string
  readonly configFile: string
  readonly configText: string
  /** Redacted from every line coturn prints. */
  readonly secrets: readonly string[]
  readonly probe: ProbeTarget
  readonly log: (message: string) => void
  /** coturn's whole environment: nothing of the relay's own is passed on. */
  readonly env?: Readonly<Record<string, string>>
  readonly timing?: Partial<SupervisorTiming>
  readonly now?: () => number
}

export interface TurnSupervisor {
  start(): void
  stop(): Promise<void>
  /** A renewed certificate: SIGUSR2 to coturn. */
  reload(): void
  status(): TurnStatus
  /** May /v1/turn hand out credentials? Not while failed or stopped. */
  available(): boolean
}

export const backoffDelay = (attempt: number, firstMs: number, maxMs: number): number => Math.min(firstMs * 2 ** attempt, maxMs)

type Phase = 'idle' | 'running' | 'backoff' | 'stopping' | 'stopped'

interface Run {
  readonly phase: Phase
  readonly pid: number | null
  readonly spawnedAt: number | null
  readonly answeredSinceSpawn: boolean
  readonly attempt: number
  readonly restarts: number
  readonly nextRestartAt: number | null
  readonly lastExit: TurnExit | null
  readonly probe: TurnProbe
}

interface Deferred {
  readonly promise: Promise<void>
  readonly resolve: () => void
}

const deferred = (): Deferred => {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((done) => (resolve = done))
  return { promise, resolve }
}

/** Written whole and 0600 from the first byte: a new file, renamed over the old. */
const writePrivate = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.tmp`
  rmSync(temporary, { force: true })
  writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' })
  renameSync(temporary, file)
}

const exitWords = (code: number | null, signal: string | null): string =>
  code !== null ? `exited with code ${code}` : `was ended by ${signal ?? 'an unknown signal'}`

export function createTurnSupervisor(deps: SupervisorDeps): TurnSupervisor {
  const t: SupervisorTiming = { ...DEFAULT_TIMING, ...deps.timing }
  const now = deps.now ?? Date.now
  const env = deps.env ?? { PATH: process.env.PATH ?? '/usr/bin:/bin' }
  const redact = (line: string): string =>
    deps.secrets.reduce((text, secret) => (secret === '' ? text : text.split(secret).join('[redacted]')), line)
  const say = (line: string): void => deps.log(`turn: ${line}`)

  let run: Run = {
    phase: 'idle',
    pid: null,
    spawnedAt: null,
    answeredSinceSpawn: false,
    attempt: 0,
    restarts: 0,
    nextRestartAt: null,
    lastExit: null,
    probe: { consecutiveFailures: 0, lastOkAt: null, lastRttMs: null, lastError: null }
  }
  let child: ChildProcess | null = null
  let childGone: Deferred = deferred()
  let restartTimer: NodeJS.Timeout | null = null
  let probeTimer: NodeJS.Timeout | null = null
  let stopping: Promise<void> | null = null

  const ending = (): boolean => run.phase === 'stopping' || run.phase === 'stopped'

  const afterExit = (exit: TurnExit): void => {
    if (ending()) {
      run = { ...run, pid: null, lastExit: exit }
      return
    }
    const attempt = exit.ranMs >= t.stableMs ? 0 : run.attempt
    const delay = backoffDelay(attempt, t.firstBackoffMs, t.maxBackoffMs)
    say(`coturn ${exitWords(exit.code, exit.signal)} after ${exit.ranMs} ms; restarting in ${delay} ms`)
    run = { ...run, phase: 'backoff', pid: null, lastExit: exit, attempt: attempt + 1, nextRestartAt: exit.at + delay }
    restartTimer = setTimeout(() => {
      restartTimer = null
      run = { ...run, restarts: run.restarts + 1, nextRestartAt: null }
      spawnChild()
    }, delay)
  }

  const gone = (proc: ChildProcess, code: number | null, signal: string | null): void => {
    if (child !== proc) return
    child = null
    const at = now()
    childGone.resolve()
    afterExit({ code, signal, ranMs: run.spawnedAt === null ? 0 : at - run.spawnedAt, at })
  }

  const pipe = (stream: Readable | null): void => {
    if (stream !== null) createInterface({ input: stream }).on('line', (line) => say(redact(line)))
  }

  const failedToStart = (why: string): void => {
    say(`cannot start ${deps.binary} (${why})`)
    const at = now()
    run = { ...run, spawnedAt: at }
    afterExit({ code: null, signal: null, ranMs: 0, at })
  }

  function spawnChild(): void {
    let proc: ChildProcess
    try {
      writePrivate(deps.configFile, deps.configText)
      proc = spawn(deps.binary, ['-c', deps.configFile], { stdio: ['ignore', 'pipe', 'pipe'], env })
    } catch (error) {
      failedToStart((error as NodeJS.ErrnoException).code ?? (error as Error).message)
      return
    }
    child = proc
    childGone = deferred()
    run = { ...run, phase: 'running', pid: proc.pid ?? null, spawnedAt: now(), answeredSinceSpawn: false }
    pipe(proc.stdout)
    pipe(proc.stderr)
    proc.once('exit', (code, signal) => gone(proc, code, signal))
    proc.once('error', (error: NodeJS.ErrnoException) => {
      // Only a process that never started is gone here; a failed kill is not an exit.
      if (proc.pid !== undefined) return
      say(`cannot start ${deps.binary} (${error.code ?? error.message})`)
      gone(proc, null, null)
    })
  }

  const recordProbe = (result: ProbeResult): void => {
    const before = run.probe.consecutiveFailures
    if (result.ok) {
      if (before >= t.failAfter) say('answering again: /v1/turn hands out credentials')
      run = {
        ...run,
        answeredSinceSpawn: run.phase === 'running' || run.answeredSinceSpawn,
        probe: { consecutiveFailures: 0, lastOkAt: now(), lastRttMs: result.rttMs, lastError: null }
      }
      return
    }
    const failures = before + 1
    if (failures === t.failAfter) {
      say(`failed: ${failures} STUN probes in a row unanswered (${result.error}); /v1/turn answers 503 until one is`)
    }
    run = { ...run, probe: { ...run.probe, consecutiveFailures: failures, lastError: result.error } }
  }

  const probeLoop = async (): Promise<void> => {
    probeTimer = null
    if (ending()) return
    const result = await probeStun(deps.probe, t.probeTimeoutMs)
    if (ending()) return
    recordProbe(result)
    probeTimer = setTimeout(() => void probeLoop(), t.probeEveryMs)
  }

  /** True when `promise` settled within `ms`; the timer is not left behind. */
  const within = async (promise: Promise<void>, ms: number): Promise<boolean> => {
    let timer: NodeJS.Timeout | null = null
    const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)))
    const settled = await Promise.race([promise.then(() => true), late])
    if (timer !== null) clearTimeout(timer)
    return settled
  }

  const stateOf = (): TurnState => {
    if (run.phase === 'idle' || ending()) return 'stopped'
    if (run.probe.consecutiveFailures >= t.failAfter) return 'failed'
    if (run.phase === 'backoff') return 'backoff'
    return run.answeredSinceSpawn ? 'running' : 'starting'
  }

  return {
    start: () => {
      if (run.phase !== 'idle') return
      say(`starting coturn ${deps.version}: ${deps.binary} -c ${deps.configFile}`)
      spawnChild()
      probeTimer = setTimeout(() => void probeLoop(), t.firstProbeMs)
    },
    stop: () => {
      stopping ??= (async () => {
        run = { ...run, phase: 'stopping' }
        if (restartTimer !== null) clearTimeout(restartTimer)
        if (probeTimer !== null) clearTimeout(probeTimer)
        restartTimer = null
        probeTimer = null
        const proc = child
        if (proc !== null) {
          const waiting = childGone.promise
          proc.kill('SIGTERM')
          if (!(await within(waiting, t.killGraceMs))) {
            say(`coturn did not stop within ${t.killGraceMs} ms of SIGTERM; sending SIGKILL`)
            proc.kill('SIGKILL')
            await waiting
          }
        }
        run = { ...run, phase: 'stopped', pid: null, nextRestartAt: null }
      })()
      return stopping
    },
    reload: () => {
      if (child === null || process.platform === 'win32') return
      say('asking coturn to take the renewed certificate (SIGUSR2)')
      child.kill('SIGUSR2')
    },
    status: () => ({
      state: stateOf(),
      binary: deps.binary,
      version: deps.version,
      pid: run.pid,
      restarts: run.restarts,
      lastExit: run.lastExit,
      nextRestartInMs: run.nextRestartAt === null ? null : Math.max(0, run.nextRestartAt - now()),
      probe: run.probe
    }),
    available: () => {
      const state = stateOf()
      return state !== 'failed' && state !== 'stopped'
    }
  }
}
