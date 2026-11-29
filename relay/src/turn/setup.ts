import path from 'node:path'
import { turnSecretFile, type RelayConfig } from '../config'
import { readCoturnVersion, resolveTurnBinary } from './binary'
import { COTURN_CONFIG_NAME, coturnSettings, renderCoturnConfig } from './config'
import { createTurnIssuer } from './credentials'
import type { TurnDesk } from './route'
import { ensureSecret } from './secret'
import { createTurnSupervisor, type TurnSupervisor } from './supervisor'

/**
 * EVERYTHING `up` NEEDS BEFORE coturn CAN RUN, decided before a listener
 * opens: which binary, that it is 4.6.0 or later, the shared secret (made on
 * first start), and the config it is started with. Any of them missing is
 * one sentence and exit 70 — the relay does not half-start with a TURN it
 * already knows cannot work. (Once running, a coturn that fails is the
 * supervisor's to report, and the relay keeps serving.)
 */

type Env = Readonly<Record<string, string | undefined>>

export interface RelayTurn {
  readonly supervisor: TurnSupervisor
  readonly desk: TurnDesk
}

export type TurnCheck = { readonly ok: true; readonly binary: string; readonly version: string } | { readonly ok: false; readonly message: string }
export type TurnPrepared = { readonly ok: true; readonly turn: RelayTurn } | { readonly ok: false; readonly message: string }

export interface TurnSetupInput {
  readonly config: RelayConfig
  readonly env: Env
  /** The directory the bundle is in, where a `turnserver` beside it is looked for. */
  readonly bundleDir: string | null
}

/** coturn's own environment: a PATH, and nothing of the relay's. */
const childEnv = (env: Env): Record<string, string> => ({ PATH: env.PATH ?? '/usr/bin:/bin' })

/** systemd's RuntimeDirectory (/run/cookrew-relay) when there is one, else <stateDir>/turn. */
export const turnRunDir = (env: Env, stateDir: string): string => {
  const runtime = env.RUNTIME_DIRECTORY?.split(':')[0]
  return runtime !== undefined && runtime !== '' && path.isAbsolute(runtime) ? runtime : path.join(stateDir, 'turn')
}

/** The binary and its version, or why TURN cannot run. Reads nothing else, writes nothing. */
export function checkTurn(input: TurnSetupInput): TurnCheck {
  const found = resolveTurnBinary({ configured: input.config.turn.binary, bundleDir: input.bundleDir, pathEnv: input.env.PATH })
  if (!found.ok) {
    return {
      ok: false,
      message: `turn.enabled is true, but no coturn was found (looked for ${found.tried.join(', ') || 'turnserver on an empty PATH'}). Install it (apt install coturn), set turn.binary, or run with --no-turn.`
    }
  }
  const version = readCoturnVersion(found.path, childEnv(input.env))
  return version.ok ? { ok: true, binary: found.path, version: version.version } : { ok: false, message: version.message }
}

export function prepareTurn(input: TurnSetupInput & { readonly log: (message: string) => void }): TurnPrepared {
  const checked = checkTurn(input)
  if (!checked.ok) return checked
  const { config } = input
  const runDir = turnRunDir(input.env, config.stateDir)
  const secretFile = turnSecretFile(config)
  try {
    const { secret, created } = ensureSecret(secretFile)
    const configText = renderCoturnConfig(coturnSettings(config, runDir), secret)
    const configFile = path.join(runDir, COTURN_CONFIG_NAME)
    const supervisor = createTurnSupervisor({
      binary: checked.binary,
      version: checked.version,
      configFile,
      configText,
      secrets: [secret],
      probe: { host: '127.0.0.1', port: config.turn.port },
      log: input.log,
      env: childEnv(input.env)
    })
    const issuer = createTurnIssuer({
      secret,
      host: new URL(config.publicOrigin).hostname,
      port: config.turn.port,
      tlsPort: config.turn.tlsPort,
      ttlSeconds: config.turn.ttlSeconds
    })
    if (created) input.log(`turn: made a new shared secret at ${secretFile} (0600)`)
    input.log(`turn: coturn ${checked.version} at ${checked.binary}`)
    // Counted against the account at coturn (credentials.ts): the device only decides how often it may ask (route.ts).
    const desk = { status: supervisor.status, available: supervisor.available, issue: (holder: { readonly account: string }) => issuer.issue(holder.account) }
    return { ok: true, turn: { supervisor, desk } }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}
