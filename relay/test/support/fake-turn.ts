import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * A `turnserver` a test can install: an executable shell script that runs
 * fake-turnserver.mjs under this node with the behaviour baked in, exactly
 * where a config's `turn.binary` points. The supervisor spawns it the way it
 * would spawn coturn, with nothing but `-c <config>`.
 */

const FIXTURE = fileURLToPath(new URL('./fake-turnserver.mjs', import.meta.url))

export type FakeMode = 'reply' | 'silent' | 'exit' | 'hang'

export interface FakeOptions {
  readonly mode: FakeMode
  /** What `--version` prints. */
  readonly version?: string
  readonly code?: number
  readonly after?: number
  readonly replies?: number
  readonly skip?: number
  readonly leak?: boolean
  /** The file's name in `dir`; `turnserver` by default. */
  readonly name?: string
}

export interface FakeEvent {
  readonly pid: number
  readonly event: 'start' | 'sigterm' | 'sigterm-ignored' | 'sigusr2'
  readonly args?: readonly string[]
  readonly configMode?: number
  readonly env?: readonly string[]
}

export interface FakeTurn {
  readonly binary: string
  readonly events: () => readonly FakeEvent[]
}

/** A word for sh, in single quotes. */
const shq = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`

export function fakeTurnserver(dir: string, options: FakeOptions): FakeTurn {
  const name = options.name ?? 'turnserver'
  const binary = path.join(dir, name)
  const record = path.join(dir, `${name}.events.ndjson`)
  const flags = [
    `--fake-mode=${options.mode}`,
    `--fake-record=${record}`,
    `--fake-version=${options.version ?? "Coturn-4.6.2 'Gorst'"}`,
    ...(options.code === undefined ? [] : [`--fake-code=${options.code}`]),
    ...(options.after === undefined ? [] : [`--fake-after=${options.after}`]),
    ...(options.replies === undefined ? [] : [`--fake-replies=${options.replies}`]),
    ...(options.skip === undefined ? [] : [`--fake-skip=${options.skip}`]),
    ...(options.leak === true ? ['--fake-leak'] : [])
  ]
  writeFileSync(binary, `#!/bin/sh\nexec ${shq(process.execPath)} ${shq(FIXTURE)} ${flags.map(shq).join(' ')} "$@"\n`)
  chmodSync(binary, 0o755)
  const events = (): readonly FakeEvent[] =>
    existsSync(record)
      ? readFileSync(record, 'utf8')
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => JSON.parse(line) as FakeEvent)
      : []
  return { binary, events }
}

/** Is a process with this pid still there? */
export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
