import { spawnSync } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import path from 'node:path'

/**
 * WHICH coturn, AND IS IT NEW ENOUGH.
 *
 *   turn.binary, when it is set — and then only that file
 *   else `turnserver` beside the bundle (a box that ships the two together)
 *   else `turnserver` on $PATH (Debian/Ubuntu's coturn: /usr/bin/turnserver)
 *
 * Older than 4.6.0 is not run: 4.6.0 is the floor the relay's config is
 * written for (relay/README.md · TURN), and an older coturn may read an
 * option the relay writes differently, or not at all, without saying so.
 */

export const TURNSERVER = 'turnserver'
export const MIN_COTURN: readonly [number, number, number] = [4, 6, 0]
const VERSION_TIMEOUT_MS = 5_000

export type BinaryFound = { readonly ok: true; readonly path: string } | { readonly ok: false; readonly tried: readonly string[] }

const runnable = (file: string): boolean => {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

export function resolveTurnBinary(input: {
  readonly configured: string | null
  readonly bundleDir: string | null
  readonly pathEnv: string | undefined
}): BinaryFound {
  const candidates =
    input.configured !== null
      ? [input.configured]
      : [
          ...(input.bundleDir === null ? [] : [path.join(input.bundleDir, TURNSERVER)]),
          ...(input.pathEnv ?? '')
            .split(path.delimiter)
            .filter((dir) => dir !== '' && path.isAbsolute(dir))
            .map((dir) => path.join(dir, TURNSERVER))
        ]
  const tried = [...new Set(candidates)]
  const found = tried.find(runnable)
  return found === undefined ? { ok: false, tried } : { ok: true, path: found }
}

/** The first `major.minor.patch` in what `--version` printed. */
export function parseCoturnVersion(text: string): [number, number, number] | null {
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(text)
  return found === null ? null : [Number(found[1]), Number(found[2]), Number(found[3])]
}

const atLeast = (have: readonly number[], want: readonly number[]): boolean => {
  const first = have.findIndex((part, index) => part !== want[index])
  return first < 0 || have[first] > want[first]
}

export type VersionRead = { readonly ok: true; readonly version: string } | { readonly ok: false; readonly message: string }

/** Ask the binary its version; refuse one older than MIN_COTURN, or one that will not say. */
export function readCoturnVersion(binary: string, env: Readonly<Record<string, string>> = {}): VersionRead {
  const ran = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: VERSION_TIMEOUT_MS, env, stdio: ['ignore', 'pipe', 'pipe'] })
  if (ran.error !== undefined) {
    return { ok: false, message: `${binary} --version could not be run (${(ran.error as NodeJS.ErrnoException).code ?? ran.error.message})` }
  }
  const version = parseCoturnVersion(`${ran.stdout ?? ''}\n${ran.stderr ?? ''}`)
  const minimum = MIN_COTURN.join('.')
  if (version === null) return { ok: false, message: `${binary} --version printed no version, so it is not known to be coturn ${minimum} or later` }
  const shown = version.join('.')
  return atLeast(version, MIN_COTURN)
    ? { ok: true, version: shown }
    : { ok: false, message: `${binary} is coturn ${shown}, and the relay needs ${minimum} or later` }
}
