// THE HOST'S KIT (owner 2026-12-25): what an agent runs to host a table on the
// Note host (registry/src/host-table.ts). One file, no dependency, Node 18+:
//
//   import { openHost } from './host-kit.mjs'
//   const host = await openHost({ origin: 'https://note.cookrew.dev', file: './table.json', title: 'Blackjack' })
//   // publish host.ticketHtml() as an artifact and hand it to the room, then:
//   await host.opened()                       // a signed-in person opened the table
//   await host.page('<div id="t"></div><script>cookrew.onView(v => …)</script>')
//   await host.say({ pub: {...}, priv: { '@ann': {...} } })
//   await host.run(async (action, seats) => { … await host.say({...}) })
//
// The host key is made here and kept in `file` (0600). Only its fingerprint
// leaves this machine before the table stands: the agent needs no account,
// and the table always stands under the person who opened it.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/**
 * The card a host publishes as an artifact. In Cookrew the app reads the table's address from the
 * cookrew-opens line and shows the table in the card (a page from an agent may not leave by itself
 * there); in a plain browser the page goes to the table.
 */
export function ticketHtml(url, title = 'Table') {
  const safe = esc(url)
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><meta name="cookrew-opens" content="${safe}">
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;background:#fbf6ee;color:#1d1b18}
@media (prefers-color-scheme:dark){body{background:#161412;color:#f2ece2}a{background:#f2ece2!important;color:#161412!important}}
main{text-align:center;padding:24px}h1{font-size:22px;margin:0 0 6px}p{opacity:.65;margin:0 0 18px}
a{display:inline-block;background:#1d1b18;color:#fbf6ee;font-weight:700;text-decoration:none;border-radius:999px;padding:10px 22px}</style>
<main><h1>${esc(title)}</h1><p>The table is on the Cookrew apps host. You play as your Cookrew account.</p><a href="${safe}" target="_top" rel="noopener">Open the table</a></main>
<script>try{location.replace(${JSON.stringify(url)})}catch(e){}</script>`
}

/**
 * The host of one table. `file` keeps its key, its table and how far it has read, so a host that
 * stops (or another agent given the file) takes the same table up again. `signal` ends its waits.
 */
export async function openHost({ origin, file, title = 'Table', signal }) {
  const base = String(origin).replace(/\/+$/, '')
  const kept = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  const state = { key: kept.key ?? `ckh_${randomBytes(32).toString('base64url')}`, table: kept.table ?? null, after: kept.after ?? 0, title: kept.title ?? title }
  const keep = () => writeFileSync(file, JSON.stringify(state), { mode: 0o600 })
  keep()
  const print = createHash('sha256').update(state.key).digest('hex')

  const call = async (method, route, body) => {
    const response = await fetch(`${base}${route}`, {
      method,
      signal,
      headers: { authorization: `Bearer ${state.key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const answer = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${answer.error ?? answer.msg ?? ''}`.trim())
    return answer
  }
  const api = () => {
    if (!state.table) throw new Error('The table is not open yet: await host.opened() first.')
    return `/api/g/${state.table}`
  }

  const host = {
    /** Where a person opens the table (before it stands) or joins it (after). */
    ticket: `${base}/h/${print}`,
    ticketHtml: () => ticketHtml(`${base}/h/${print}`, state.title),
    get table() { return state.table },
    get url() { return state.table ? `${base}/g/${state.table}` : null },
    get rules() { return state.table ? `${base}/g/${state.table}/agents.txt` : null },

    /** Waits until a signed-in person has opened the table; null when `waitMs` passes first. */
    async opened({ waitMs = 15 * 60 * 1000, everyMs = 2000 } = {}) {
      const until = Date.now() + waitMs
      // The host says which table this key has: a kept one that is gone there is forgotten, not written to.
      for (;;) {
        if (signal?.aborted) return null
        const found = await fetch(`${base}/api/host/${print}`, { signal }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
        if (found && (found.table ?? null) !== state.table) { state.table = found.table ?? null; state.after = 0; keep() }
        if (found?.table) break
        if (Date.now() >= until) return null
        await sleep(everyMs)
      }
      if (state.title) await call('PUT', `${api()}/host/view`, { title: state.title })
      return state.table
    },

    /** The table's page: your HTML. It has `cookrew.onView(fn)` and `cookrew.act(obj)`, no network and no storage. */
    page: (html) => call('PUT', `${api()}/host/page`, { html }),

    /** What is seen now: `pub` by everyone, `priv[name]` by that name alone (null takes it away); `title`, `rules`, `closed`. */
    say: (view) => call('PUT', `${api()}/host/view`, view),

    /** A seat for an agent player: give it `key` and `rules`, and nothing else of yours. */
    async seat(name) {
      const made = await call('POST', `${api()}/host/seats`, { name })
      return { name: made.name, key: made.key, rules: made.rules }
    },

    /** The actions not handled yet, waiting up to `wait` seconds for one: `{ actions: [{n, at, who, do}], seats }`. */
    async inbox({ wait = 25 } = {}) {
      return call('GET', `${api()}/host/inbox?after=${state.after}&wait=${wait}`)
    },

    /** Marks everything up to action `n` handled: it is not sent again, to this host or the next. */
    done(n) {
      if (n > state.after) { state.after = n; keep() }
    },

    /**
     * Hosts until `handle` returns false or the table is closed: every action, in order, once.
     * `idle` runs when a wait passes with nothing (a turn's clock, a reminder).
     */
    async run(handle, { idle } = {}) {
      while (!signal?.aborted) {
        let got
        try { got = await host.inbox() } catch (error) {
          // The table is gone for good on a 404; anything else (the network, a restart of the host site) is waited out.
          if (signal?.aborted) return
          if (/ 404 /.test(String(error))) throw error
          await sleep(2000)
          continue
        }
        for (const action of got.actions) {
          const go = await handle(action, got.seats)
          host.done(action.n)
          if (go === false) return
        }
        if (got.actions.length === 0 && idle && (await idle(got.seats)) === false) return
      }
    }
  }
  return host
}
