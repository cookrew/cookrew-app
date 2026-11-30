import { isReplicaSocketPath } from '../../shared/replica-wire'

/**
 * WHICH LINES A PAGE REPLICA MAY TRAVEL: sealed, the direct link, the LAN, never
 * the plain relay line (replica-route.ts says why). Its own small module so the
 * HTTP gate (mobile-api.ts) can ask without loading the recorder.
 */

const pathnameOf = (path: string): string => {
  try {
    return new URL(path, 'http://localhost').pathname
  } catch {
    return ''
  }
}

/** A replica socket asked for over the plain relay line is refused; nothing else changes. */
export const replicaLineRefused = (path: string, plainRelayLine: boolean): boolean =>
  plainRelayLine && isReplicaSocketPath(pathnameOf(path))
