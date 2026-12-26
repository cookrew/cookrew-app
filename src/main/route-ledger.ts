/**
 * WHICH REQUESTS THE MACHINE ANSWERS, AND HOW LONG EACH TAKES, by route.
 *
 * The health readout (loop-health.ts) named the periodic loops and the questions asked of the
 * terminal host, and nothing about the HTTP API every surface drives the machine through. Twice
 * that hid a load in plain sight: a console that asked every agent's whole history at connect
 * (252 asks, 20 MB) and a page that drew a thumbnail of every card were found only by opening a
 * browser of one's own beside the app and counting its requests, and the owner's own window,
 * whose requests cross a pipe and no port, could not be counted at all.
 *
 * So each answered request is counted under its ROUTE: the door it came by, the method, the path
 * with every segment that is not one of the API's own words (route-words.ts) folded to `:id`, and
 * the NAMES of its query keys. Never a value: an id, a role's or a file's name, a workspace's slug or
 * a token cannot end up in a readout, and the number of routes stays the number the API has. Kept by the minute for the same fifteen minutes as the
 * loop's windows, as a count, the time from the request to its whole answer, and the longest one.
 */
import { performance } from 'node:perf_hooks'
import { ROUTE_WORDS } from './route-words'

/** A query key said as it is: a short lowercase name, as the API's own are. Another one is `:key`. */
const KEY = /^[a-z]{1,12}$/
/** A path deeper than this ends in `/…`: the API's own routes are shallower. */
const SEGMENTS_KEPT = 7
const KEYS_KEPT = 4

/**
 * `own GET /api/terminal/:id/turns ?limit` for the owner's window asking `/api/terminal/7f3c…/turns?limit=8`.
 * `door` is the way in: `own` for the owner's own door, `net` for a listener.
 */
export function routeLabel(door: string, method: string, url: string): string {
  const cut = url.indexOf('?')
  const rawPath = cut === -1 ? url : url.slice(0, cut)
  const rawQuery = cut === -1 ? '' : url.slice(cut + 1)
  const segments = rawPath.split('/').slice(1)
  const said = segments.slice(0, SEGMENTS_KEPT).map((segment) => (segment === '' || ROUTE_WORDS.has(segment) ? segment : ':id'))
  const path = `/${said.join('/')}${segments.length > SEGMENTS_KEPT ? '/…' : ''}`
  const keys = [...new Set(rawQuery.split('&').map((pair) => pair.split('=')[0]))]
    .filter((key) => key !== '')
    .map((key) => (KEY.test(key) ? key : ':key'))
    .sort()
  const query = keys.length === 0 ? '' : ` ?${[...new Set(keys)].slice(0, KEYS_KEPT).join('&')}${keys.length > KEYS_KEPT ? '&…' : ''}`
  return `${door} ${method.toUpperCase()} ${path}${query}`
}

/** What countAnswer reads of a request. */
export interface CountedRequest {
  method?: string
  url?: string
}

/** What countAnswer reads of its answer: an http.ServerResponse is one. */
export interface CountedAnswer {
  once(event: 'finish', listener: () => void): unknown
  getHeader(name: string): unknown
  /** The head as it was sent (node:http keeps it here). `writeHead(status, headers)` writes straight to it. */
  _header?: unknown
}

/**
 * The content type an answer went out with. The machine's streams are opened with
 * `writeHead(200, { 'content-type': … })`, which sets no header `getHeader` can read: the head
 * that was sent says it.
 */
function contentTypeOf(answer: CountedAnswer): string {
  const set = answer.getHeader('content-type')
  if (set !== undefined) return String(set)
  const sent = /\r\ncontent-type:[ \t]*([^\r\n]*)/i.exec(typeof answer._header === 'string' ? answer._header : '')
  return sent ? sent[1] : ''
}

/**
 * Counts a request under its route once its answer is whole. An event stream is not an answer: it
 * ends when its reader leaves, and how long somebody watched is not how long the machine took.
 */
export function countAnswer(
  count: (label: string, ms: number) => void,
  door: string,
  request: CountedRequest,
  answer: CountedAnswer,
  now: () => number = () => performance.now()
): void {
  const started = now()
  answer.once('finish', () => {
    if (contentTypeOf(answer).toLowerCase().startsWith('text/event-stream')) return
    count(routeLabel(door, request.method ?? 'GET', request.url ?? '/'), now() - started)
  })
}

export interface RouteStats {
  /** Requests answered. */
  count: number
  /** From each request to its whole answer, summed, in milliseconds. */
  ms: number
  /** The longest of them. */
  maxMs: number
}

export interface RouteLedgerDeps {
  now?: () => number
  /** One bucket's length; a minute by default. */
  bucketMs?: number
  /** Buckets kept; fifteen by default. */
  keep?: number
  /** Routes counted by name in one bucket; what comes after them is counted under `other`. */
  maxRoutes?: number
}

export interface RouteLedger {
  /** A request under `label` was answered, `ms` after it came. */
  note(label: string, ms: number): void
  /** Every route of the kept minutes, the costliest first. */
  read(): Record<string, RouteStats>
}

/** What a route folds into once a bucket holds `maxRoutes` names. */
export const OTHER_ROUTES = 'other'

const round = (ms: number): number => Math.round(ms * 100) / 100

export function createRouteLedger(deps: RouteLedgerDeps = {}): RouteLedger {
  const now = deps.now ?? Date.now
  const bucketMs = deps.bucketMs ?? 60_000
  const keep = deps.keep ?? 15
  const maxRoutes = deps.maxRoutes ?? 300
  /** Bucket number -> its routes. Only this module writes it. */
  const buckets = new Map<number, Map<string, RouteStats>>()

  const live = (): number => {
    const current = Math.floor(now() / bucketMs)
    for (const number of buckets.keys()) if (number <= current - keep) buckets.delete(number)
    return current
  }

  return {
    note(label, ms) {
      const current = live()
      const bucket = buckets.get(current) ?? new Map<string, RouteStats>()
      if (!buckets.has(current)) buckets.set(current, bucket)
      const name = bucket.has(label) || bucket.size < maxRoutes ? label : OTHER_ROUTES
      const before = bucket.get(name)
      bucket.set(name, {
        count: (before?.count ?? 0) + 1,
        ms: (before?.ms ?? 0) + ms,
        maxMs: Math.max(before?.maxMs ?? 0, ms)
      })
    },
    read() {
      live()
      const sum = new Map<string, RouteStats>()
      for (const bucket of buckets.values()) {
        for (const [name, stats] of bucket) {
          const before = sum.get(name)
          sum.set(name, {
            count: (before?.count ?? 0) + stats.count,
            ms: (before?.ms ?? 0) + stats.ms,
            maxMs: Math.max(before?.maxMs ?? 0, stats.maxMs)
          })
        }
      }
      return Object.fromEntries(
        [...sum.entries()]
          .sort((a, b) => b[1].ms - a[1].ms)
          .map(([name, stats]) => [name, { count: stats.count, ms: round(stats.ms), maxMs: round(stats.maxMs) }])
      )
    }
  }
}
