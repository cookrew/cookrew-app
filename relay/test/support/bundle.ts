import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * THE BUILT PROGRAM, as an operator runs it: relay/build.mjs into a folder of
 * the test's own (never relay/dist, which may be stale), then the bundle run
 * with a clean environment — a COOKREW_RELAY_* left in the developer's shell
 * must not change what a test sees.
 */

export const RELAY_DIR = fileURLToPath(new URL('../../', import.meta.url))
export const BUNDLE_NAME = 'cookrew-relay.mjs'

export function buildBundle(outdir: string): string {
  const built = spawnSync(process.execPath, [path.join(RELAY_DIR, 'build.mjs'), '--outdir', outdir], { encoding: 'utf8' })
  if (built.status !== 0) throw new Error(`relay build failed (${built.status}):\n${built.stdout}\n${built.stderr}`)
  return path.join(outdir, BUNDLE_NAME)
}

const cleanEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: process.env.HOME ?? '/tmp',
  ...extra
})

export interface Ran {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export function runBundle(bundle: string, args: readonly string[], env: Record<string, string> = {}): Ran {
  const ran = spawnSync(process.execPath, [bundle, ...args], { encoding: 'utf8', env: cleanEnv(env), timeout: 20_000 })
  return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr }
}

/** The bundle run as a file, by its shebang — how systemd's ExecStart runs it. */
export function execBundle(bundle: string, args: readonly string[]): Ran {
  const ran = spawnSync(bundle, [...args], { encoding: 'utf8', env: cleanEnv(), timeout: 20_000 })
  return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr }
}

export interface Running {
  readonly child: ChildProcess
  readonly output: () => string
  readonly exited: Promise<number | null>
}

export function startBundle(bundle: string, args: readonly string[]): Running {
  const child = spawn(process.execPath, [bundle, ...args], { env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (text: string) => void (output += text))
  child.stderr?.on('data', (text: string) => void (output += text))
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)))
  return { child, output: () => output, exited }
}

/** A port nobody is using this instant: for a listener a second process must find. */
export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      probe.close(() => resolve(port))
    })
  })

/** Where a running relay listens, from its "listening {…}" line. */
export interface Listening {
  readonly https: { readonly port: number }
  readonly health: { readonly port: number }
}

/**
 * Wait for the relay to say where it listens. A relay that exits first fails
 * the wait at once; either way the error carries everything it said, so a
 * failure names its cause instead of only "timed out".
 */
export async function listening(running: Running, ms = 15_000): Promise<Listening> {
  const deadline = Date.now() + ms
  for (;;) {
    const said = /listening (\{.*\})/.exec(running.output())
    if (said) return JSON.parse(said[1] as string) as Listening
    const { exitCode, signalCode } = running.child
    if (exitCode !== null || signalCode !== null) throw new Error(`the relay exited (${exitCode ?? signalCode}) before it listened:\n${running.output()}`)
    if (Date.now() > deadline) throw new Error(`the relay did not listen within ${ms} ms; it said:\n${running.output()}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
