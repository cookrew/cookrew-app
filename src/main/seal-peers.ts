import type { KeyFingerprint } from '../shared/key-fingerprint'
import type { Fields } from '../shared/seal2/frames'
import { pairWords, startDeviceHandshake, type DeviceSigner, type DeviceVerifier } from '../shared/seal2/handshake'
import { sealedFetch, type SealedRequest, type SealedResponse } from '../shared/seal2/http'
import { runSeal2Link, Seal2RefusedError, shakeHandsOverHttp, type Seal2Link } from '../shared/seal2/http-link'
import type { Seal2Stream } from '../shared/seal2/stream'
import type { SealPinStore } from './seal-pins'
import type { AccountRefusal } from '../shared/account-v2'

/**
 * openStream(peer, kind): THIS DESKTOP TO ANOTHER OF THE SAME ACCOUNT, SEALED.
 *
 * The interface other lanes build on (cross-device Cookrew, lane Magpie's
 * model traffic). `peer` is the other desktop's account device id; the session
 * is cookrew-seal/2 device mode (shared/seal2/handshake.ts), carried down the
 * relay's machine path under this desktop's account session, so the relay sees
 * ciphertext and which two machines talk, and nothing else.
 *
 * One session per peer, opened on first use and opened again after it ends.
 * A stream is never carried over to a new session: a request in flight when a
 * session dies fails, and the caller decides whether it is safe to send again.
 *
 *   const stream = await peers.openStream(id, 'http', { ':method': 'POST', ':path': '/v1/messages', ... })
 *   const answer = await peers.fetch(id, { method: 'POST', path: '/v1/messages', headers, body })
 *
 * Kinds besides "http" are answered by whoever registered them at the far end
 * (canvas-seal-terminus.ts · SealTerminusDeps.kinds).
 */

export interface SealPeersDeps {
  /** This desktop's account device key. Null with no account: nothing can be dialled. */
  self(): DeviceSigner | null
  readonly verify: DeviceVerifier
  /** One request to another machine of the account down the relay (account-v2.ts · relayed). Throws when there is no way. */
  relayed(deviceId: string, route: string, init: RequestInit): Promise<Response>
  /** With the policy at "pinned", only pairs whose words the owner compared are dialled. */
  readonly pins?: SealPinStore
  /** A session to this desktop opened: first contact is when its words are offered to the owner. */
  onContact?(peer: string): void
  /** A session to this desktop is open, until `ended` settles. */
  onOpen?(peer: string, ended: Promise<void>): void
  readonly retryMs?: number
  log?(line: string): void
}

/**
 * A SHORTER WAY TO A PEER FOR ITS SESSION'S OWN REQUESTS (a direct line): the `~seal` calls of an
 * open session go over it while it stands, and through the relay again when it does not. It
 * carries sealed records alone and is never what lets anybody in: a session is only ever
 * opened through the relay, by both computers' keys.
 */
export interface PeerRoad {
  /** One request to that machine, its path the machine's own. Rejects when the road cannot carry it. */
  fetch(path: string, init: RequestInit): Promise<Response>
  /** Settles when the road has ended, however it ended. */
  readonly ended: Promise<void>
  /** Let go of: the session ended, another road took its place, or this one failed a request. */
  close(): void
}

export interface SealPeers {
  openStream(peer: string, kind: string, fields?: Fields): Promise<Seal2Stream>
  fetch(peer: string, request: SealedRequest): Promise<SealedResponse>
  /** The words this desktop and that one both show for their pair. */
  words(peer: string): Promise<KeyFingerprint>
  /** Puts the open session to that desktop on a road. False, and the road closed, when there is none. */
  road(peer: string, road: PeerRoad): Promise<boolean>
  /** Ends every session. */
  close(): void
  /** Ends the session to that desktop only. */
  closePeer(peer: string): void
}

export class SealPeerRefusedError extends Error {}

export class SealPeerRelayError extends Error {
  constructor(readonly reason: AccountRefusal) {
    super(`No way to that machine: ${reason}`)
  }
}

const HANDSHAKE_MS = 15_000

/** Stop this caller waiting without cancelling a shared dial. */
async function waitForConnection<T>(connection: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return connection
  signal.throwIfAborted()
  let stop: () => void = () => undefined
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([connection, aborted])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/** One session, and the road it is on: null, the relay. */
interface PeerSession extends Seal2Link {
  take(road: PeerRoad): void
}

const isDown = (route: string): boolean => route.startsWith('/~seal/down')

/** An answer that says when its body stops coming, ended or broken: before its reader sees it. */
function watched(answer: Response, stopped: () => void): Response {
  if (answer.body === null) return answer
  const reader = answer.body.getReader()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (!done) return controller.enqueue(value)
        stopped()
        controller.close()
      } catch (error) {
        stopped()
        controller.error(error)
      }
    },
    cancel: (reason) => reader.cancel(reason)
  })
  return new Response(body, { status: answer.status, headers: answer.headers })
}

export function createSealPeers(deps: SealPeersDeps): SealPeers {
  const links = new Map<string, Promise<PeerSession>>()
  const log = deps.log ?? ((): void => undefined)

  const dial = async (peer: string, onEnded: () => void): Promise<PeerSession> => {
    const self = deps.self()
    if (self === null) throw new SealPeerRefusedError('This desktop is not signed in to an account.')
    if (deps.pins !== undefined && !deps.pins.allows(peer)) throw new SealPeerRefusedError('Compare the words for this machine on both screens first.')
    const http = {
      url: (path: string) => path,
      fetchFn: ((input, init) => deps.relayed(peer, String(input), init ?? {})) as typeof fetch,
      retryMs: deps.retryMs
    }
    const started = await startDeviceHandshake({ self, to: peer, verify: deps.verify })
    const deadline = AbortSignal.timeout(HANDSHAKE_MS)
    const handshake = { ...http, fetchFn: ((input, init) => http.fetchFn(input, { ...init, signal: deadline })) as typeof fetch }
    const done = await waitForConnection(
      shakeHandsOverHttp(handshake, started, async (said) => new Seal2RefusedError('device', `The other machine refused: ${typeof said?.error === 'string' ? said.error : 'no reason'}.`)),
      deadline
    )
    deps.onContact?.(peer)
    let on: PeerRoad | null = null
    /** Back to the relay, if the session is still on that road. */
    const leave = (road: PeerRoad): boolean => {
      if (on !== road) return false
      on = null
      road.close()
      return true
    }
    const carry = async (route: string, init: RequestInit): Promise<Response> => {
      const road = on
      if (road === null) return deps.relayed(peer, route, init)
      const back = (): void => {
        if (leave(road)) link.rehome()
      }
      try {
        const answer = await road.fetch(route, init)
        // The long answer broke off: asked again through the relay at once. Taken for a miss, all that
        // comes in stood still for a retry's wait, unless the road had said its end first.
        return isDown(route) ? watched(answer, back) : answer
      } catch (error) {
        // The asker stopped it: not the road's doing.
        if (init.signal?.aborted) throw error
        // What was being read on it is asked again too, unless this is that very ask.
        if (leave(road) && !isDown(route)) link.rehome()
        return deps.relayed(peer, route, init)
      }
    }
    let over: () => void = () => undefined
    const ended = new Promise<void>((resolve) => (over = resolve))
    const link = runSeal2Link({ ...http, fetchFn: ((input, init) => carry(String(input), init ?? {})) as typeof fetch }, done.session, {
      onClose: (why) => {
        log(`seal peers: the session to ${peer} ended, ${why}`)
        if (on !== null) leave(on)
        over()
        onEnded()
      },
      log
    })
    deps.onOpen?.(peer, ended)
    return {
      ...link,
      take(road) {
        on?.close()
        on = road
        link.rehome()
        void road.ended
          .catch(() => undefined)
          .then(() => {
            if (leave(road)) link.rehome()
          })
      }
    }
  }

  const linkTo = (peer: string): Promise<PeerSession> => {
    const live = links.get(peer)
    if (live !== undefined) return live
    const forget = (): void => {
      if (links.get(peer) === opening) links.delete(peer)
    }
    const opening: Promise<PeerSession> = dial(peer, forget)
    links.set(peer, opening)
    opening.catch(forget)
    return opening
  }

  const connectionTo = async (peer: string) => {
    const link = await linkTo(peer)
    if (!link.connection.closed) return link.connection
    links.delete(peer)
    return (await linkTo(peer)).connection
  }

  return {
    openStream: async (peer, kind, fields = {}) => (await connectionTo(peer)).openStream(kind, fields),
    fetch: async (peer, request) => {
      request.signal?.throwIfAborted()
      const connection = await waitForConnection(connectionTo(peer), request.signal)
      request.signal?.throwIfAborted()
      return sealedFetch(connection, request)
    },
    words: async (peer) => {
      const self = deps.self()
      if (self === null) throw new SealPeerRefusedError('This desktop is not signed in to an account.')
      return pairWords(self.deviceId, peer)
    },
    async road(peer, road) {
      const session = await links.get(peer)?.catch(() => null)
      if (!session || session.connection.closed) {
        road.close()
        return false
      }
      session.take(road)
      return true
    },
    closePeer(peer) {
      const link = links.get(peer)
      links.delete(peer)
      void link?.then((open) => open.close()).catch(() => undefined)
    },
    close() {
      for (const [peer, link] of links) {
        links.delete(peer)
        void link.then((open) => open.close()).catch(() => undefined)
      }
    }
  }
}
