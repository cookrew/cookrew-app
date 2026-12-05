import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { originAllowed } from '../browser-cast'
import type { BrowserInstance } from '../browser-instance'
import { UNNAMED_VIEWER } from '../cast-viewer'
import { DEFAULT_DRAIN_THRESHOLD } from '../screencast-pace'
import { cameOverRelayLine } from '../seal-proof'
import { acceptKey } from '../ws-frame'
import type { ViewerWho } from '../../shared/remote-access'
import { isLayoutSocketPath, layoutEncodingAsked } from '../../shared/layout-wire'
import type { CastEncoderHost } from '../cast-encoder'
import { LayoutSession, type LayoutCard } from './layout-session'
import { LayoutSocket } from './layout-socket'

/**
 * WHERE A PHONE OPENS A CARD'S LAYOUT STREAM: `/api/browser/:id/layout`, a WebSocket beside the live view's
 * `/stream` (browser-cast.ts), let in by the same rules and carried by the same bridges.
 *
 *   the switch       off (`~/.cookrew/replica.json`, layout-setting.ts), the socket is refused before anything
 *                    else is asked: no card looked up;
 *   the pairing      the token in the socket's own query, exactly as the live view checks it; the TV wall's
 *                    read-only token is not one. Origin filters, as there;
 *   the card         one that streams in main (`enabled`), and that does not refuse this viewer (`refusalFor`);
 *   the line         never the plain relay line: a layout list is the page's text, which a relay could read and
 *                    keep far more cheaply than pixels. It travels sealed, on the direct link, or on the LAN.
 *
 * One session per phone (layout-session.ts); a card's pages are watched once for every phone (layout-captures.ts,
 * page-bodies.ts). The live view is untouched: `dispatchUpgrade` hands every other path to the cast as before.
 */
export interface LayoutRouteDeps {
  getInstance(browserId: string): Promise<BrowserInstance | null>
  enabled(browserId: string): boolean
  paired(credential: string | null): boolean
  who?(credential: string | null): ViewerWho
  allowedOrigins?(): readonly string[]
  /** The switch (layout-setting.ts · layoutOn). */
  layoutOn(): boolean
  /** Where ROI video is encoded; absent, no ROI pixels at all. */
  encoder?: CastEncoderHost
}

export interface LayoutRoute {
  handles(request: Pick<IncomingMessage, 'url'>): boolean
  upgrade(request: IncomingMessage, socket: Duplex): void
  drop(browserId: string): void
  shutdown(): void
  activeCount(): number
}

const pathnameOf = (url: string | undefined): string => {
  try {
    return new URL(url ?? '/', 'http://localhost').pathname
  } catch {
    return ''
  }
}

export { layoutLineRefused } from './layout-line'

/** The server's upgrade: a layout stream to its route, everything else to the cast as it always went. */
export const dispatchUpgrade =
  (layout: Pick<LayoutRoute, 'handles' | 'upgrade'>, cast: (request: IncomingMessage, socket: Duplex) => void) =>
  (request: IncomingMessage, socket: Duplex): void =>
    layout.handles(request) ? layout.upgrade(request, socket) : cast(request, socket)

const browserIdOf = (pathname: string): string | null => {
  const segment = pathname.split('/')[3] ?? ''
  try {
    return decodeURIComponent(segment) || null
  } catch {
    return null
  }
}

export function createLayoutRoute(deps: LayoutRouteDeps): LayoutRoute {
  const sockets = new Set<LayoutSocket>()

  const admitted = (request: IncomingMessage, url: URL, browserId: string | null): browserId is string =>
    deps.layoutOn() &&
    browserId !== null &&
    typeof request.headers['sec-websocket-key'] === 'string' &&
    deps.paired(url.searchParams.get('token')) &&
    originAllowed(request, deps.allowedOrigins?.() ?? []) &&
    !cameOverRelayLine(request) &&
    deps.enabled(browserId)

  function upgrade(request: IncomingMessage, socket: Duplex): void {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const browserId = isLayoutSocketPath(url.pathname) ? browserIdOf(url.pathname) : null
    if (!admitted(request, url, browserId)) return void socket.destroy()
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey(request.headers['sec-websocket-key'] as string)}\r\n\r\n`
    )
    const who = deps.who?.(url.searchParams.get('token')) ?? UNNAMED_VIEWER
    const gzip = layoutEncodingAsked(url.searchParams) === 'gzip'
    const conn = new LayoutSocket(socket, browserId, () => sockets.delete(conn))
    sockets.add(conn)
    if (socket.destroyed) return conn.close()
    void deps
      .getInstance(browserId)
      .then((instance) => attach(conn, instance, who, gzip))
      .catch((error: unknown) => {
        console.error('The layout stream could not start:', error)
        conn.picture('broken')
      })
  }

  async function attach(conn: LayoutSocket, instance: BrowserInstance | null, who: ViewerWho, gzip: boolean): Promise<void> {
    if (conn.closed) return
    const refuse = (reason: 'page' | 'off'): void => conn.picture(reason)
    if (!instance) return refuse('page')
    if (instance.refusalFor?.(who)) return refuse('off')
    // From a viewer's first attach on, this card keeps its page bodies (a phone coming later finds them).
    await instance.markWatched?.()
    if (conn.closed) return
    const session = new LayoutSession({
      card: instance as BrowserInstance & LayoutCard,
      viewerId: `layout-${randomUUID()}`,
      gzip,
      ...(deps.encoder ? { encoder: deps.encoder } : {}),
      mayDrive: () => !instance.viewportState.agentHeld && (instance.mayDrive?.(who) ?? true),
      drainThreshold: DEFAULT_DRAIN_THRESHOLD,
      line: {
        send: (text) => conn.send(text),
        backlog: () => conn.writable(),
        onceDrained: (callback) => conn.onceDrained(callback),
        close: () => conn.close()
      }
    })
    conn.serve(session, () => session.close())
    if (conn.closed) return
    await session.start()
  }

  return {
    handles: (request) => isLayoutSocketPath(pathnameOf(request.url)),
    upgrade,
    drop: (browserId) => {
      for (const conn of [...sockets]) if (conn.browserId === browserId) conn.close()
    },
    shutdown: () => {
      for (const conn of [...sockets]) conn.close()
    },
    activeCount: () => sockets.size
  }
}
