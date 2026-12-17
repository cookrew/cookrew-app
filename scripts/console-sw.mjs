/**
 * THE CONSOLE'S SERVICE WORKER, written at build time (vite.console.config.ts).
 *
 * ONE VERSION, ONE CACHE, EVERYTHING IN IT. At install it takes the page and
 * every file the build emitted; from then on the page and its files come from
 * that cache. A page that is open keeps the worker it was opened with, and so
 * always finds the chunks its own build named, whatever has been deployed
 * since. A new build is a new worker with a new cache (the build names it by
 * a digest of its own files, so two builds never share one): the browser
 * installs it beside the old one and it takes over when the old page is gone,
 * or when a page's person presses for the new build.
 *
 * AFTER THE WASM CONSOLE IT COMES IN AT ONCE. The Wasm console (0.7.2–0.7.3,
 * and the owner's trial on 2026-12-03; scripts/console-wasm.mjs names its
 * caches `<version>-wasm-<build>`) has no button that asks a worker in, so a
 * React worker installed over it would wait until every tab of it was closed,
 * and the browser would stay on the Wasm console meanwhile. A React worker
 * that finds such a cache skips the wait; a React page does not reload when a
 * worker it did not ask for comes in (console/console-version.ts). It then
 * drops the Wasm caches, and keeps the React build before it as below: so it
 * comes in early once, and the next build waits again.
 *
 * THE BUILD BEFORE IT IS KEPT, ONE BACK. When a worker takes over because one
 * tab pressed, another tab may still be running the old build, and the parts
 * that tab has not loaded yet are only in the old cache. So a taking-over
 * worker keeps that one cache and answers its files to whoever asks. A file of
 * no build it knows is asked of the host past every cache, and if the host
 * answers with the page (as a static host does for an address that is no
 * file) that is refused as a 404: a page run as a script is an error nobody
 * can read, and kept by the browser it would outlive the next deploy.
 *
 * IT NEVER TOUCHES AN API ANSWER. It answers GETs of this origin's own files
 * and nothing else: a request to the registry or to a machine is another
 * origin and is not even looked at.
 *
 * A PUSH IS SHOWN, ALWAYS (HITL phase 4). The browser has decrypted it; the
 * worker shows its title and body, and a message it cannot read is still
 * shown as a plain "An agent needs you", because a push that shows nothing is
 * one a browser (iOS above all) punishes by taking push away. A press on it
 * brings an open console forward and tells the page where to go
 * (`CONSOLE_OPEN_MESSAGE`), or opens the console at that address: the agent's
 * full view, the artifact's full view, its workspace, or its machine
 * (console/console-route.ts). Only ids of
 * the shapes the console's own addresses take are put in a path, so a message
 * can never name an address off this origin.
 *
 * THE WAY OUT (`consoleWorkerKillSwitch`): a worker that deletes every cache
 * and unregisters itself. sw.js is served `no-cache`, so deploying that file
 * reaches every browser the next time it opens the page.
 */

/** What the worker posts an open console when its notification is pressed: `{ type, path }`. */
export const CONSOLE_OPEN_MESSAGE = 'cookrew-open'
/** Where the worker leaves a pressed notification's address for the page to take (console-push.ts · takePendingOpen). */
export const CONSOLE_PENDING_CACHE = 'cookrew-pending-open'
export const CONSOLE_PENDING_KEY = '/__cookrew-pending-open'

/** @param {{ version: string, assets: readonly string[], wasmShards?: boolean }} input */
export function consoleWorkerSource({ version, assets, wasmShards = false }) {
  const files = [...new Set(assets)].filter((path) => path.startsWith('/') && path !== '/sw.js').sort()
  return `/* Cookrew console service worker ${version}. Generated: do not edit. */
const PREFIX = 'cookrew-console-'
const CACHE = ${JSON.stringify(`cookrew-console-${version}`)}
// The page, by the address a static host serves it at without a redirect: an answer that came by
// way of a redirect ("/index.html" to "/") is refused for a navigation, and would break every load.
const SHELL = '/'
const FILES = ${JSON.stringify(files)}
const HELD = new Set(FILES)
${
  wasmShards
    ? ''
    : `// The Wasm console's caches (scripts/console-wasm.mjs: \`<version>-wasm-<build>\`).
const WASM = /^cookrew-console-.+-wasm-[0-9a-f]+$/
`
}
self.addEventListener('install', (event) => {
  // Past the browser's own HTTP cache: a stale copy must not be what a new version keeps.
  const fresh = [SHELL, ...FILES].map((path) => new Request(new URL(path, self.location.origin), { cache: 'reload' }))
${
  wasmShards
    ? '  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(fresh)).then(() => self.skipWaiting()))'
    : `  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(fresh))
      // The Wasm console's page never asks a worker in: after it, this one comes in at once.
      .then(() => caches.keys())
      .then((keys) => (keys.some((key) => WASM.test(key)) ? self.skipWaiting() : undefined))
  )`
}
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => {
        // In the order they were made: the last console cache that is not this one is the build before it.${
          wasmShards
            ? ''
            : `
        // A Wasm console's cache is none of this console's builds: it goes, and the React build before stays.`
        }
        const before = keys.filter((key) => key.startsWith(PREFIX) && key !== CACHE${wasmShards ? '' : ' && !WASM.test(key)'}).slice(-1)
        const kept = new Set([CACHE, ...before])
        return Promise.all(keys.filter((key) => !kept.has(key)).map((key) => caches.delete(key)))
      })
      .then(() => self.clients.claim())
  )
})

// A newer worker waits beside the old one. It comes in early only when the page asks, which the page does
// only when its person pressed for the new build (console/console-version.ts).
self.addEventListener('message', (event) => {
  if (event.data === 'take-over') self.skipWaiting()
})

const isPage = (answer) => (answer.headers.get('content-type') || '').includes('text/html')
const ofAnotherBuild = (key, request) =>
  caches
    .match(key)
    .then((hit) => hit || fetch(request, { cache: 'no-store' }).then((answer) => (isPage(answer) ? new Response('', { status: 404 }) : answer)))

const held = (key, request) => caches.open(CACHE).then((cache) => cache.match(key)).then((hit) => hit || fetch(request))

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (['/note-connect', '/note-connect.html', '/note-connect.js'].includes(url.pathname)) return
  if (request.mode === 'navigate') return event.respondWith(held(SHELL, request))
  if (HELD.has(url.pathname)) return event.respondWith(held(url.pathname, request))
${wasmShards ? "  // The large immutable shards are downloaded on demand and use HTTP caching.\n  if (url.pathname.startsWith('/assets/wasm/')) return\n" : ''}  if (url.pathname.startsWith('/assets/')) event.respondWith(ofAnotherBuild(url.pathname, request))
})

// ── notifications (HITL phase 4) ──────────────────────────────────────────
const OPEN = ${JSON.stringify(CONSOLE_OPEN_MESSAGE)}
const ICON = '/icon-192.png'
const GENERIC = { title: 'gulpill 咕噜皮', body: 'An agent needs you', tag: 'cookrew' }
const NOWHERE = { machineId: null, workspaceId: null, agentId: null }
// The shapes the console's own addresses take (console-route.ts, shared/machine-relay.ts).
const MACHINE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PLAIN_ID = /^[A-Za-z0-9_-]{1,64}$/
const TAG = /^[A-Za-z0-9_.:-]{1,128}$/

const isId = (value, shape) => typeof value === 'string' && shape.test(value)
const isOptionalId = (value) => value === null || isId(value, PLAIN_ID)

// The message as the desktop wrote it, or null for anything else.
function noteOf(data) {
  let payload = null
  try {
    payload = data ? data.json() : null
  } catch {
    payload = null
  }
  if (!payload || typeof payload !== 'object' || payload.v !== 1) return null
  const { title, body, tag, machineId, workspaceId, agentId } = payload
  if (typeof title !== 'string' || title.trim() === '' || typeof body !== 'string' || !isId(tag, TAG)) return null
  if (!isId(machineId, MACHINE_ID) || !isOptionalId(workspaceId) || !isOptionalId(agentId)) return null
  // An artifact's (an agent made or changed it): kept only when it is an id, else the message is its workspace's.
  const item = isId(payload.itemId, PLAIN_ID) ? { itemId: payload.itemId } : {}
  return { title: title.slice(0, 120), body: body.slice(0, 400), tag, data: { machineId, workspaceId, agentId, ...item }, clear: clearOf(payload.clear) }
}

// The tags the desktop took down since its last push (answered, read, put off, gone): taken down here too.
function clearOf(list) {
  return Array.isArray(list) ? list.slice(0, 24).filter((tag) => isId(tag, TAG)) : []
}

const takeDown = (tags) =>
  tags.length === 0
    ? Promise.resolve()
    : self.registration
        .getNotifications()
        .then((shown) => shown.filter((n) => tags.includes(n.tag)).forEach((n) => n.close()))
        .catch(() => undefined)

self.addEventListener('push', (event) => {
  const note = noteOf(event.data)
  const shown = note || { ...GENERIC, data: NOWHERE }
  event.waitUntil(
    takeDown(note ? note.clear : []).then(() => self.registration.showNotification(shown.title, { body: shown.body, tag: shown.tag, data: shown.data, icon: ICON }))
  )
})

// The console's address for where a notification came from: the agent, its workspace, its machine, or the machines.
function pathOf(data) {
  if (!data || typeof data !== 'object' || !isId(data.machineId, MACHINE_ID)) return '/'
  const machine = '/d/' + data.machineId
  if (data.workspaceId === null || data.workspaceId === undefined) return machine
  if (!isId(data.workspaceId, PLAIN_ID)) return '/'
  const workspace = machine + '/w/' + data.workspaceId
  if (isId(data.agentId, PLAIN_ID)) return workspace + '/a/' + data.agentId + '?full=1'
  return isId(data.itemId, PLAIN_ID) ? workspace + '?side=items&item=' + data.itemId : workspace
}

const ours = (client) => {
  try {
    return new URL(client.url).origin === self.location.origin
  } catch {
    return false
  }
}

// Where a press goes, left for the page itself: an iPhone opening the console from cold (a Home
// Screen app not running) starts it at its own start address, whatever openWindow was given.
const PENDING_CACHE = ${JSON.stringify(CONSOLE_PENDING_CACHE)}
const PENDING_KEY = ${JSON.stringify(CONSOLE_PENDING_KEY)}
const leavePending = (path) =>
  Promise.resolve()
    .then(() => caches.open(PENDING_CACHE))
    .then((cache) => cache.put(PENDING_KEY, new Response(JSON.stringify({ path, at: Date.now() }), { headers: { 'content-type': 'application/json' } })))
    .catch(() => undefined)

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const path = pathOf(event.notification.data)
  event.waitUntil(
    leavePending(path).then(() => self.clients.matchAll({ type: 'window', includeUncontrolled: true })).then((found) => {
      const open = found.filter(ours)
      const target = open.find((client) => client.focused) || open[0]
      if (!target) return self.clients.openWindow(path)
      // Forward first, while the press still counts as the person's own act; then where to go.
      return Promise.resolve(target.focus()).then(() => target.postMessage({ type: OPEN, path }))
    })
  )
})
`
}

/** The worker that ends workers: every cache deleted, itself unregistered. A page already open goes to the network from its next load. */
export function consoleWorkerKillSwitch() {
  return `/* Cookrew console service worker: the way out. */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.registration.unregister())
  )
})
`
}
