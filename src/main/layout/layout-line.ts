import { isLayoutSocketPath } from '../../shared/layout-wire'

/**
 * WHICH LINES A LAYOUT STREAM MAY TRAVEL: sealed, the direct link, the LAN, never the plain relay line
 * (layout-route.ts says why). Its own small module so the HTTP gate (mobile-api.ts) can ask without loading the
 * stream.
 */

const pathnameOf = (path: string): string => {
  try {
    return new URL(path, 'http://localhost').pathname
  } catch {
    return ''
  }
}

/** A replica socket asked for over the plain relay line is refused; nothing else changes. */
export const layoutLineRefused = (path: string, plainRelayLine: boolean): boolean =>
  plainRelayLine && isLayoutSocketPath(pathnameOf(path))
