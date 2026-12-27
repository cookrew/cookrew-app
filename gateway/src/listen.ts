import type { Server } from 'node:http'

/**
 * BINDS THE GATEWAY'S SERVER. A port that cannot be had rejects. Bound, the
 * server goes on hearing its own errors (a connection that could not be
 * taken) and hands each to `onError`: one nobody hears ends the process.
 */
export function listenOn(server: Server, port: number, host: string, onError: (code: string) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      server.on('error', (error: NodeJS.ErrnoException) => onError(error.code ?? 'unknown'))
      const address = server.address()
      resolve(typeof address === 'object' && address !== null ? address.port : port)
    })
  })
}
