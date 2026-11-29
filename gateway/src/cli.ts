import { accessSync, constants, statSync } from 'node:fs'
import { startGateway, type RunningGateway } from './app'
import { readConfig, type GatewayConfig } from './config'
import { makeLog } from './log'
import { createOpenApi, fileAccessToken } from './openapi'
import { revokeUpstream } from './sub-keys'

/**
 * THE COMMANDS.
 *
 *   cookrew-gateway [serve]       run (systemd's ExecStart)
 *   cookrew-gateway check-config  the settings, the token file and the state folder, said in lines; 0 or 78
 *   cookrew-gateway revoke-subkey <username>
 *                                 a compromised key: delete the user's upstream sub-keys. The running
 *                                 gateway sees the key gone (the key API says so) and makes a new one;
 *                                 the user's spend stays in the ledger.
 *   cookrew-gateway --version
 *
 * Settings come from COOKREW_GATEWAY_* only (config.ts). Nothing here prints
 * the access token: only whether its file is there, readable and private.
 */

declare const __GATEWAY_VERSION__: string
export const VERSION = typeof __GATEWAY_VERSION__ === 'string' ? __GATEWAY_VERSION__ : 'dev'
export const EXIT_CONFIG = 78

export interface CliIo {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly out: (line: string) => void
  readonly err: (line: string) => void
  readonly onSignal: (signal: NodeJS.Signals, handler: () => void) => void
}

/** What is wrong with the token file, or null when it is there, readable and private. */
export function tokenFileProblem(file: string): string | null {
  try {
    accessSync(file, constants.R_OK)
    const stat = statSync(file)
    if (!stat.isFile() || stat.size === 0) return `the access token file ${file} is empty or not a file`
    if ((stat.mode & 0o077) !== 0) return `the access token file ${file} is readable by others; chmod 600 it`
    return null
  } catch {
    return `the access token file ${file} cannot be read by this user`
  }
}

function checked(io: CliIo): GatewayConfig | null {
  const read = readConfig(io.env)
  if (!read.ok) {
    read.errors.forEach((error) => io.err(`cookrew-gateway: ${error}`))
    return null
  }
  const problem = tokenFileProblem(read.config.accessTokenFile)
  if (problem !== null) {
    io.err(`cookrew-gateway: ${problem}`)
    return null
  }
  return read.config
}

async function serve(io: CliIo, config: GatewayConfig): Promise<number> {
  const log = makeLog(io.out)
  let running: RunningGateway
  try {
    running = await startGateway(config, log)
  } catch (error) {
    io.err(`cookrew-gateway: could not start (${error instanceof Error ? error.message : 'unknown error'})`)
    return 1
  }
  return new Promise<number>((resolve) => {
    const stop = (): void => {
      log({ ev: 'stopping' })
      void running.stop().then(() => resolve(0))
    }
    io.onSignal('SIGTERM', stop)
    io.onSignal('SIGINT', stop)
  })
}

async function revoke(io: CliIo, config: GatewayConfig, user: string | undefined): Promise<number> {
  if (user === undefined || !/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(user)) {
    io.err('cookrew-gateway: revoke-subkey <username>')
    return 64
  }
  try {
    const api = createOpenApi({ base: config.upstream, token: fileAccessToken(config.accessTokenFile) })
    const count = await revokeUpstream(api, config.keyTag, user)
    io.out(`cookrew-gateway: deleted ${count} upstream sub-key(s) of ${user}`)
    return 0
  } catch (error) {
    io.err(`cookrew-gateway: could not revoke (${error instanceof Error ? error.message : 'unknown error'})`)
    return 1
  }
}

export async function runCli(args: readonly string[], io: CliIo): Promise<number> {
  const command = args[0] ?? 'serve'
  if (command === '--version' || command === 'version') {
    io.out(`cookrew-gateway ${VERSION}`)
    return 0
  }
  if (command !== 'serve' && command !== 'check-config' && command !== 'revoke-subkey') {
    io.err(`cookrew-gateway: unknown command "${command}" (serve, check-config, revoke-subkey, --version)`)
    return 64
  }
  const config = checked(io)
  if (config === null) return EXIT_CONFIG
  if (command === 'revoke-subkey') return revoke(io, config, args[1])
  if (command === 'check-config') {
    io.out(`cookrew-gateway ${VERSION}: config ok; ${config.host}:${config.port} → ${config.upstream}; models ${config.models.join(', ')}`)
    return 0
  }
  return serve(io, config)
}
