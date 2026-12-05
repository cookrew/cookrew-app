import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { originAllowed } from '../browser-cast'
import type { BrowserInstance } from '../browser-instance'
import { UNNAMED_VIEWER } from '../cast-viewer'
import { DEFAULT_DRAIN_THRESHOLD } from '../screencast-pace'
import { cameOverRelayLine } from '../seal-proof'
import { acceptKey } from '../ws-frame'
import type { ViewerWho } from '../../shared/remote-access'
import { isReplicaSocketPath, replicaDataAsked, replicaEncodingAsked, replicaTellsNative, type ReplicaEncoding } from '../../shared/replica-wire'
import { randomUUID } from 'node:crypto'
import { layoutModeAsked } from '../../shared/layout-wire'
import type { CastEncoderHost } from '../cast-encoder'
import { LayoutSession, type LayoutCard } from '../layout/layout-session'
import { ReplicaHub, type ReplicaHubOptions } from './replica-hub'
import { serveReplicaResource } from './replica-res-route'
import { ReplicaSocket } from './replica-socket'
import { ReplicaViewer } from './replica-viewer'

/**
 * WHERE A PHONE OPENS A CARD'S PAGE REPLICA: `/api/browser/:id/replica`, a
 * WebSocket beside the live view's `/stream` (browser-cast.ts), let in by the
 * same rules and carried by the same bridges.
 *
 *   the switch       off (replica-setting.ts), the socket is refused before
 *                    anything else is asked: no card looked up, no recorder.
 *   the pairing      the token in the socket's own query, exactly as the live
 *                    view checks it (`paired`); the TV wall's read-only token
 *                    is not one. Origin filters, as there.
 *   the card         one that streams in main (`enabled`), and that does not
 *                    refuse this viewer (`refusalFor`).
 *   the line         never the plain relay line. A replica is the page's text,
 *                    which a relay could read and keep far more cheaply than
 *                    pixels; it travels sealed, on the direct link, or on the
 *                    LAN. The relay cannot carry a WebSocket, so the only way
 *                    in from it is the socket bridge, and mobile-api.ts refuses
 *                    a replica path on a plain-line bridge request
 *                    (`replicaLineRefused`). The upgrade checks the line marker
 *                    too, in case anything ever forwards one.
 *
 * The live view is untouched: `dispatchUpgrade` hands every other path to the
 * cast exactly as before, switch on or off.
 *
 * The query also carries what this phone asked for: `enc=gzip`, `native=1`, and
 * `data=low` (the low-data tile plan, replica-hub.ts). Each is read strictly; a
 * phone that says nothing gets today's plan.
 *
 * Beside the socket, `…/replica/res` serves a ref's bytes (replica-res-route.ts)
 * by the same rules, from the hub the socket started.
 */

export interface ReplicaRouteDeps {
  getInstance(browserId: string): Promise<BrowserInstance | null>
  enabled(browserId: string): boolean
  paired(credential: string | null): boolean
  who?(credential: string | null): ViewerWho
  allowedOrigins?(): readonly string[]
  /** The switch, read for every viewer (replica-setting.ts · replicaEnabled). */
  replicaOn(): boolean
  hub?: ReplicaHubOptions
  /** The layout stream (`mode=layout`): where its ROI video is encoded; absent, no ROI pixels at all. */
  layout?: { readonly encoder?: CastEncoderHost }
}

export interface ReplicaRoute {
  handles(request: Pick<IncomingMessage, 'url'>): boolean
  upgrade(request: IncomingMessage, socket: Duplex): void
  /** GET …/replica/res: a ref's bytes (replica-res-route.ts); false for any other request. */
  serveResource(request: IncomingMessage, response: ServerResponse): Promise<boolean>
  /** The card's replica, if a phone has started one. */
  hubOf(browserId: string): ReplicaHub | null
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

export { replicaLineRefused } from './replica-line'

/** The server's upgrade: a replica socket to the replica, everything else to the cast as it always went. */
export const dispatchUpgrade =
  (replica: Pick<ReplicaRoute, 'handles' | 'upgrade'>, cast: (request: IncomingMessage, socket: Duplex) => void) =>
  (request: IncomingMessage, socket: Duplex): void =>
    replica.handles(request) ? replica.upgrade(request, socket) : cast(request, socket)

const browserIdOf = (pathname: string): string | null => {
  const segment = pathname.split('/')[3] ?? ''
  try {
    return decodeURIComponent(segment) || null
  } catch {
    return null
  }
}

export function createReplicaRoute(deps: ReplicaRouteDeps): ReplicaRoute {
  const hubs = new Map<string, ReplicaHub>()
  const sockets = new Set<ReplicaSocket>()
  /**
   * A card's hub being closed (a viewer left, the card was dropped). Its stop removes the page's binding, its
   * control and the DOM watch: a new hub started in that page meanwhile would lose them, its hello never
   * arrive, and every intent be stale. So a new hub waits for the last one to finish closing.
   */
  const closing = new Map<string, Promise<void>>()

  const settled = (browserId: string): Promise<void> => closing.get(browserId) ?? Promise.resolve()

  const hubFor = (browserId: string, instance: BrowserInstance): ReplicaHub => {
    const known = hubs.get(browserId)
    if (known) return known
    const hub = new ReplicaHub(instance, deps.hub)
    hubs.set(browserId, hub)
    return hub
  }

  /** Close a hub after taking it out of the map, and remember until its stop is done (settled, above). */
  const closeHub = (browserId: string, hub: ReplicaHub): void => {
    hubs.delete(browserId)
    const done = Promise.resolve(hub.close()).catch(() => undefined)
    closing.set(browserId, done)
    void done.then(() => {
      if (closing.get(browserId) === done) closing.delete(browserId)
    })
  }

  const admitted = (request: IncomingMessage, url: URL, browserId: string | null): browserId is string =>
    // The switch first: off, nothing about the card or the caller is even read.
    deps.replicaOn() &&
    browserId !== null &&
    typeof request.headers['sec-websocket-key'] === 'string' &&
    deps.paired(url.searchParams.get('token')) &&
    originAllowed(request, deps.allowedOrigins?.() ?? []) &&
    !cameOverRelayLine(request) &&
    deps.enabled(browserId)

  function upgrade(request: IncomingMessage, socket: Duplex): void {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const browserId = isReplicaSocketPath(url.pathname) ? browserIdOf(url.pathname) : null
    if (!admitted(request, url, browserId)) return void socket.destroy()
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey(request.headers['sec-websocket-key'] as string)}\r\n\r\n`
    )
    const who = deps.who?.(url.searchParams.get('token')) ?? UNNAMED_VIEWER
    // A phone that can open gzip says so (`?enc=gzip`); an old one says nothing and is sent plain.
    const encoding = replicaEncodingAsked(url.searchParams)
    // The layout stream (`mode=layout`): the same door, the same rules, its own session per phone.
    if (layoutModeAsked(url.searchParams)) {
      const conn = new ReplicaSocket(socket, browserId, () => sockets.delete(conn))
      sockets.add(conn)
      if (socket.destroyed) return conn.close()
      void deps
        .getInstance(browserId)
        .then((instance) => attachLayout(conn, instance, who, encoding === 'gzip'))
        .catch((error: unknown) => {
          console.error('The layout stream could not start:', error)
          conn.send(JSON.stringify({ t: 'lpicture', reason: 'broken' }))
          conn.close()
        })
      return
    }
    // A phone that will say when its copy is drawn (`native=1`) gets tiles only from then on.
    const tellsNative = replicaTellsNative(url.searchParams)
    // A phone that wants the low-data plan (`data=low`) is counted while it watches (replica-hub.ts).
    const dataLow = replicaDataAsked(url.searchParams)
    const conn = new ReplicaSocket(socket, browserId, () => sockets.delete(conn))
    sockets.add(conn)
    if (socket.destroyed) return conn.close()
    void deps
      .getInstance(browserId)
      .then((instance) => attach(conn, browserId, instance, who, { encoding, tellsNative, dataLow }))
      .catch(() => conn.fail('the card is not running'))
  }

  async function attachLayout(conn: ReplicaSocket, instance: BrowserInstance | null, who: ViewerWho, gzip: boolean): Promise<void> {
    if (conn.closed) return
    const refuse = (reason: 'page' | 'off'): void => {
      conn.send(JSON.stringify({ t: 'lpicture', reason }))
      conn.close()
    }
    if (!instance) return refuse('page')
    if (instance.refusalFor?.(who)) return refuse('off')
    // From a viewer's first attach on, this card keeps its page bodies (a phone coming later finds them).
    await instance.markWatched?.()
    const card = instance as BrowserInstance & LayoutCard
    const session = new LayoutSession({
      card,
      viewerId: `layout-${randomUUID()}`,
      gzip,
      ...(deps.layout?.encoder ? { encoder: deps.layout.encoder } : {}),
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

  async function attach(
    conn: ReplicaSocket,
    browserId: string,
    instance: BrowserInstance | null,
    who: ViewerWho,
    asked: { readonly encoding: ReplicaEncoding; readonly tellsNative: boolean; readonly dataLow: boolean }
  ): Promise<void> {
    if (conn.closed) return
    if (!instance) return conn.fail('the card is not running')
    if (instance.refusalFor?.(who)) return conn.fail('this card is not shown to this viewer')
    await settled(browserId)
    if (conn.closed) return
    const hub = hubFor(browserId, instance)
    if (!(await hub.enter(asked.dataLow))) return conn.picture()
    if (conn.closed) return hub.leave(asked.dataLow)
    // One rule for a phone's scroll and its intents, asked when each arrives and again as an intent runs.
    const maySteer = (): boolean => !instance.viewportState.agentHeld && (instance.mayDrive?.(who) ?? true)
    const viewer = new ReplicaViewer(
      {
        send: (text) => conn.send(text),
        ready: () => conn.writable() <= DEFAULT_DRAIN_THRESHOLD,
        onceReady: (callback) => conn.onceDrained(callback)
      },
      hub.session,
      {
        scroll: (id, x, y) => hub.scroll(id, x, y),
        act: (intent) => hub.act(intent, maySteer),
        maySteer,
        encoding: asked.encoding,
        tellsNative: asked.tellsNative,
        onNative: () => hub.refreshTiles()
      }
    )
    const unhearTiles = hub.onTile(
      (tile) => viewer.tile(tile),
      (gen) => viewer.drawn(gen)
    )
    conn.serve(viewer, () => {
      unhearTiles()
      hub.leave(asked.dataLow)
    })
    viewer.start()
  }

  return {
    handles: (request) => isReplicaSocketPath(pathnameOf(request.url)),
    upgrade,
    serveResource: (request, response) =>
      serveReplicaResource(request, response, {
        replicaOn: deps.replicaOn,
        paired: deps.paired,
        enabled: deps.enabled,
        ...(deps.who ? { who: deps.who } : {}),
        getInstance: deps.getInstance,
        resource: (browserId, gen, ref) => hubs.get(browserId)?.resource(gen, ref) ?? null
      }),
    hubOf: (browserId) => hubs.get(browserId) ?? null,
    drop: (browserId) => {
      for (const conn of [...sockets]) if (conn.browserId === browserId) conn.close()
      const hub = hubs.get(browserId)
      if (hub) closeHub(browserId, hub)
    },
    shutdown: () => {
      for (const conn of [...sockets]) conn.close()
      for (const [browserId, hub] of hubs) closeHub(browserId, hub)
    },
    activeCount: () => sockets.size
  }
}
