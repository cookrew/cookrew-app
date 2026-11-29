import { RELAY_LICENSES, RELAY_VERSION } from './build-info'
import { EXIT_CONFIG, configPathFrom, formatConfigErrors, loadConfig, type ListenAddress, type RelayConfig } from './config'
import { checkTurn, prepareTurn } from './turn/setup'
import { EXIT_SOFTWARE, runUp, type RelaySignal } from './up'

/**
 * cookrew-relay's commands.
 *
 *   cookrew-relay up [--config <file>] [--no-turn]
 *   cookrew-relay check-config [--config <file>] [--no-turn]
 *   cookrew-relay --health [--config <file>]      exit 0 healthy, 1 not
 *   cookrew-relay --version
 *   cookrew-relay --licenses
 *
 * Exit codes are sysexits: 64 a command it does not know, 78 a config that
 * does not validate, 70 a server that could not start — and, with
 * turn.enabled, a coturn that is missing or older than 4.6.0. `--no-turn`
 * runs (and checks) the relay without TURN whatever the config says.
 */

export const EXIT_USAGE = 64
export const EXIT_UNHEALTHY = 1
const HEALTH_TIMEOUT_MS = 2_000

export interface CliIo {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly out: (text: string) => void
  readonly err: (text: string) => void
  readonly onSignal: (signal: RelaySignal, handler: () => void) => () => void
  /** The directory the bundle is in: a `turnserver` beside it is used before $PATH's. */
  readonly bundleDir?: string
}

export const USAGE = `usage: cookrew-relay <command> [options]

  up [--config <file>] [--no-turn]   run the relay (and coturn, when turn.enabled)
  check-config [--config <file>] [--no-turn]
                                     validate the config, the files it names and coturn
  --health [--config <file>]         ask the running relay on loopback (exit 0/1)
  --version                          print the version
  --licenses                         print the licences of what ships with it

The config is --config, else $COOKREW_RELAY_CONFIG, else /etc/cookrew-relay/relay.json.
Any setting can be overridden as COOKREW_RELAY_<SECTION>_<KEY>, e.g. COOKREW_RELAY_LISTEN_HTTPS=:8443.`

interface Parsed {
  readonly command: 'up' | 'check-config' | 'health' | 'version' | 'licenses' | 'help'
  readonly noTurn: boolean
}

/** The command, or null when the arguments are not one. */
function parse(argv: readonly string[]): Parsed | null {
  const flags = new Set(['--no-turn'])
  const rest = argv.filter((arg, index) => !(arg === '--config' || argv[index - 1] === '--config' || arg.startsWith('--config=')))
  if (argv.includes('--config') && argv[argv.indexOf('--config') + 1] === undefined) return null
  const words = rest.filter((arg) => !flags.has(arg))
  const noTurn = rest.includes('--no-turn')
  const only = (command: Parsed['command']): Parsed | null =>
    words.length === 1 && (!noTurn || command === 'up' || command === 'check-config') ? { command, noTurn } : null
  switch (words[0]) {
    case 'up':
      return only('up')
    case 'check-config':
      return only('check-config')
    case '--health':
      return only('health')
    case '--version':
      return only('version')
    case '--licenses':
      return only('licenses')
    case '--help':
    case '-h':
    case 'help':
      return only('help')
    default:
      return null
  }
}

const urlHost = (address: ListenAddress): string => {
  const host = address.host ?? '127.0.0.1'
  return host.includes(':') ? `[${host}]` : host
}

async function health(argv: readonly string[], io: CliIo): Promise<number> {
  const loaded = loadConfig({ path: configPathFrom(argv, io.env), env: io.env, checkFiles: false })
  if (!loaded.ok) {
    io.err(formatConfigErrors(loaded))
    return EXIT_UNHEALTHY
  }
  const address = loaded.config.listen.health
  const url = `http://${urlHost(address)}:${address.port}/health`
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
    const body = (await response.json()) as { ok?: unknown; version?: unknown }
    if (response.ok && body.ok === true) {
      io.out(`healthy: ${String(body.version)} at ${url}`)
      return 0
    }
    io.err(`unhealthy: ${url} answered ${response.status}`)
  } catch (error) {
    io.err(`unhealthy: ${url} (${error instanceof Error ? error.message : String(error)})`)
  }
  return EXIT_UNHEALTHY
}

/** Does this run start coturn? turn.enabled, unless --no-turn says otherwise. */
const runsTurn = (config: RelayConfig, noTurn: boolean): boolean => config.turn.enabled && !noTurn

function checkConfig(argv: readonly string[], noTurn: boolean, io: CliIo): number {
  const loaded = loadConfig({ path: configPathFrom(argv, io.env), env: io.env })
  if (!loaded.ok) {
    io.err(formatConfigErrors(loaded))
    return EXIT_CONFIG
  }
  const { config } = loaded
  io.out(`${loaded.path}: valid — node ${config.node.id} (${config.node.name}) at ${config.publicOrigin}`)
  if (!runsTurn(config, noTurn)) return 0
  const turn = checkTurn({ config, env: io.env, bundleDir: io.bundleDir ?? null })
  if (!turn.ok) {
    io.err(`cookrew-relay: ${turn.message}`)
    return EXIT_SOFTWARE
  }
  io.out(`turn: coturn ${turn.version} at ${turn.binary}`)
  return 0
}

async function up(argv: readonly string[], noTurn: boolean, io: CliIo): Promise<number> {
  const loaded = loadConfig({ path: configPathFrom(argv, io.env), env: io.env })
  if (!loaded.ok) {
    io.err(formatConfigErrors(loaded))
    return EXIT_CONFIG
  }
  const { config } = loaded
  const log = (message: string): void => io.out(`${new Date().toISOString()} ${message}`)
  const upIo = { log, err: io.err, onSignal: io.onSignal }
  if (!runsTurn(config, noTurn)) {
    if (config.turn.enabled) log('turn: --no-turn: coturn is not started, and /v1/turn is not there')
    return runUp(config, RELAY_VERSION, upIo)
  }
  const prepared = prepareTurn({ config, env: io.env, bundleDir: io.bundleDir ?? null, log })
  if (!prepared.ok) {
    io.err(`cookrew-relay: ${prepared.message}`)
    return EXIT_SOFTWARE
  }
  return runUp(config, RELAY_VERSION, upIo, prepared.turn)
}

export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const parsed = parse(argv)
  if (parsed === null) {
    io.err(USAGE)
    return EXIT_USAGE
  }
  switch (parsed.command) {
    case 'version':
      io.out(RELAY_VERSION)
      return 0
    case 'licenses':
      io.out(RELAY_LICENSES)
      return 0
    case 'help':
      io.out(USAGE)
      return 0
    case 'check-config':
      return checkConfig(argv, parsed.noTurn, io)
    case 'health':
      return health(argv, io)
    case 'up':
      return up(argv, parsed.noTurn, io)
  }
}
