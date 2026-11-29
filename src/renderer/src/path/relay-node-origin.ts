/**
 * WHERE A STANDALONE RELAY NODE ANSWERS, AS THE CONSOLE MAY TAKE IT.
 *
 * An exact https origin and nothing the URL parser would have to tidy up: no
 * path, query, fragment, credentials, default port spelled out, case, or a
 * trailing dot. Plain http only on a loopback name, a test's node. Whatever is
 * not exactly that is no node at all, never a guess at one (the desktop keeps
 * the same rule, src/main/relay-pass-line-cache.ts · readRelayOrigin).
 */

/** Longer than any host name can make an origin. */
const ORIGIN_MAX = 256
const LOOPBACK = /^(localhost|[a-z0-9-]+\.localhost|127\.0\.0\.1)$/

export function readNodeOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > ORIGIN_MAX) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') return null
  if (url.hostname.endsWith('.')) return null
  const scheme = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.test(url.hostname))
  return scheme && url.origin === value ? value : null
}
