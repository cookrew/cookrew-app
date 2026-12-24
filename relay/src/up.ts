import type { RelayConfig } from './config'
import { createRelayServer, type RelayAddresses } from './server'
import type { RelayTurn } from './turn/setup'

/**
 * `cookrew-relay up`: the server started, held until SIGTERM or SIGINT, a
 * renewed certificate taken on SIGHUP. Signals arrive through `onSignal` so a
 * test can run this without touching the process.
 *
 * With TURN (turn/setup.ts · prepareTurn), coturn is started once HTTPS is
 * listening, told of a renewed certificate on SIGHUP, and stopped with the
 * relay: both are waited for before `up` returns.
 */

export type RelaySignal = 'SIGHUP' | 'SIGTERM' | 'SIGINT'

export interface UpIo {
  readonly log: (message: string) => void
  readonly err: (text: string) => void
  /** Subscribe; the answer unsubscribes. */
  readonly onSignal: (signal: RelaySignal, handler: () => void) => () => void
}

export const EXIT_SOFTWARE = 70

export async function runUp(config: RelayConfig, version: string, io: UpIo, turn: RelayTurn | null = null): Promise<number> {
  const server = createRelayServer({ config, version, log: io.log, turn: turn?.desk ?? null })
  // Heard before anything says it is up: whoever reads "listening" and stops the relay at once
  // is answered with a clean stop, not with the process killed under its lines.
  let up = false
  let offs: readonly (() => void)[] = []
  const stopped = new Promise<RelaySignal>((resolve) => {
    offs = [
      io.onSignal('SIGHUP', () => {
        if (!up) return
        server.reloadTls()
        turn?.supervisor.reload()
      }),
      io.onSignal('SIGTERM', () => resolve('SIGTERM')),
      io.onSignal('SIGINT', () => resolve('SIGINT'))
    ]
  })
  let bound: RelayAddresses
  try {
    bound = await server.start()
  } catch (error) {
    io.err(`cookrew-relay: ${error instanceof Error ? error.message : String(error)}`)
    await server.stop()
    offs.forEach((off) => off())
    return EXIT_SOFTWARE
  }
  io.log(`cookrew-relay ${version} up as ${config.node.id} (${config.publicOrigin})`)
  io.log(`listening ${JSON.stringify(bound)}`)
  turn?.supervisor.start()
  up = true

  const signal = await stopped
  io.log(`${signal}: stopping — waiting up to ${config.limits.shutdownGraceMs} ms for exchanges in flight`)
  await Promise.all([server.stop(), turn?.supervisor.stop()])
  offs.forEach((off) => off())
  io.log('stopped')
  return 0
}
