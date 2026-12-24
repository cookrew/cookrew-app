/**
 * A HOSTED TABLE (owner 2026-12-25: 「本质上就是个网页游戏…服务端实际上是由主持agent全程管理」).
 *
 * The other tables of the apps host run rules written here (Five, Swarm). A hosted table knows
 * no rules: an agent holding the table's HOST KEY is its server. The table only keeps what a
 * game's server could not be trusted to say for itself, and carries the rest:
 *
 *   who      every action a player sends is stamped with the name its key or account gives it
 *            (apps-host.ts), numbered, and kept in the INBOX until the host has read it;
 *   views    what the host last said everyone sees (`pub`), and what each name alone sees
 *            (`priv`: a hand of cards, a secret role). A name is only ever sent its own;
 *   page     the host's own HTML, shown to every player in a frame that can reach nothing
 *            (apps-host.ts · HOST_PAGE_CSP): it is given the view and may send an action.
 *
 * The host key is made by the agent and never sent here before the table exists: a signed-in
 * person opens the table for the key's fingerprint (its SHA-256), so a table always stands under
 * a person's account, and an agent needs no account to host (a sandbox's own session opens
 * nothing here: hosted-scope.ts).
 *
 * Pure: no I/O, no clock of its own. Every change returns a new game.
 */

export interface HostAction {
  /** Its number at this table, from 1: the host asks for what came after the last it read. */
  readonly n: number
  readonly at: number
  /** `@handle` for a person, the seat's name for an agent: the table's answer, never the sender's. */
  readonly who: string
  readonly do: unknown
}

export interface HostGame {
  readonly title: string
  /** SHA-256 (hex) of the host key. */
  readonly hostHash: string
  readonly page: string
  readonly pageRev: number
  readonly pub: unknown
  readonly priv: Readonly<Record<string, unknown>>
  /** What an agent player is told about playing here, in the host's words (agents.txt). */
  readonly rules: string
  readonly rev: number
  readonly inbox: readonly HostAction[]
  /** The number the next action takes. */
  readonly next: number
  readonly closed: boolean
  /** When the host last asked or said anything; null before its first call. */
  readonly hostSeenAt: number | null
}

export const HOST_HASH = /^[a-f0-9]{64}$/
export const HOST_KEY = /^ckh_[A-Za-z0-9_-]{43}$/
export const HOST_TITLE_MAX = 80
export const HOST_PAGE_MAX = 256 * 1024
export const HOST_PUB_MAX = 64 * 1024
export const HOST_PRIV_MAX = 16 * 1024
export const HOST_PRIV_NAMES = 128
export const HOST_RULES_MAX = 8 * 1024
/** Actions waiting for the host at most: past it a player is told the host is behind. */
export const HOST_INBOX_MAX = 500
/** A host that has said nothing for this long reads as away. */
export const HOST_AWAY_MS = 45_000

const sizeOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value ?? null), 'utf8')
const cleanTitle = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, HOST_TITLE_MAX) : ''

export function emptyHost(hostHash: string, title: unknown): HostGame {
  return {
    title: cleanTitle(title) || 'Table', hostHash, page: '', pageRev: 0, pub: null, priv: {}, rules: '',
    rev: 0, inbox: [], next: 1, closed: false, hostSeenAt: null
  }
}

export type HostAnswer<T = HostGame> = { readonly ok: true; readonly game: T } | { readonly ok: false; readonly code: number; readonly error: string }
const refuse = (code: number, error: string): { ok: false; code: number; error: string } => ({ ok: false, code, error })

/** A player's action, stamped and queued for the host. */
export function hostEnqueue(game: HostGame, who: string, action: unknown, at: number): HostAnswer {
  if (game.closed) return refuse(409, 'table_closed')
  if (game.inbox.length >= HOST_INBOX_MAX) return refuse(429, 'host_behind')
  return { ok: true, game: { ...game, inbox: [...game.inbox, { n: game.next, at, who, do: action }], next: game.next + 1 } }
}

/** What the host has not read yet; everything up to `after` is let go. */
export function hostRead(game: HostGame, after: number, at: number): HostGame {
  return { ...game, inbox: game.inbox.filter((action) => action.n > after), hostSeenAt: at }
}

/**
 * What the host says is seen now. `pub` replaces the public view when given; `priv` sets each
 * name it lists (null takes a name's view away) and leaves the others; `title`, `rules` and
 * `closed` when given.
 */
export function hostSay(game: HostGame, said: Record<string, unknown>, at: number): HostAnswer {
  let next: HostGame = { ...game, hostSeenAt: at }
  if (Object.hasOwn(said, 'pub')) {
    if (sizeOf(said.pub) > HOST_PUB_MAX) return refuse(413, 'pub_too_large')
    next = { ...next, pub: said.pub ?? null }
  }
  if (Object.hasOwn(said, 'priv')) {
    const given = said.priv
    if (typeof given !== 'object' || given === null || Array.isArray(given)) return refuse(400, 'bad_priv')
    const priv: Record<string, unknown> = { ...next.priv }
    for (const [name, view] of Object.entries(given as Record<string, unknown>)) {
      if (name.length === 0 || name.length > 64) return refuse(400, 'bad_priv_name')
      if (view === null) { delete priv[name]; continue }
      if (sizeOf(view) > HOST_PRIV_MAX) return refuse(413, 'priv_too_large')
      priv[name] = view
    }
    if (Object.keys(priv).length > HOST_PRIV_NAMES) return refuse(413, 'priv_too_many')
    next = { ...next, priv }
  }
  if (Object.hasOwn(said, 'title')) next = { ...next, title: cleanTitle(said.title) || next.title }
  if (Object.hasOwn(said, 'rules')) {
    if (typeof said.rules !== 'string' || Buffer.byteLength(said.rules, 'utf8') > HOST_RULES_MAX) return refuse(413, 'rules_too_large')
    next = { ...next, rules: said.rules }
  }
  if (Object.hasOwn(said, 'closed')) next = { ...next, closed: said.closed === true }
  return { ok: true, game: { ...next, rev: next.rev + 1 } }
}

/** The host's page for this table. */
export function hostPage(game: HostGame, html: unknown, at: number): HostAnswer {
  if (typeof html !== 'string') return refuse(400, 'bad_page')
  if (Buffer.byteLength(html, 'utf8') > HOST_PAGE_MAX) return refuse(413, 'page_too_large')
  return { ok: true, game: { ...game, page: html, pageRev: game.pageRev + 1, hostSeenAt: at } }
}

/** A name leaves the table for good (its seat was taken away, its account deleted). */
export function hostLeft(game: HostGame, name: string, at: number): HostGame {
  const { [name]: _gone, ...priv } = game.priv
  const told = hostEnqueue({ ...game, priv }, name, { cookrew: 'left' }, at)
  return told.ok ? told.game : { ...game, priv }
}

/** What anyone with the link reads: never the page, a private view, the inbox or the key's hash. */
export function hostView(game: HostGame, now: number): Record<string, unknown> {
  return {
    title: game.title, pub: game.pub, rev: game.rev, pageRev: game.pageRev, closed: game.closed,
    hostLive: game.hostSeenAt !== null && now - game.hostSeenAt < HOST_AWAY_MS
  }
}

/** What one name alone reads. */
export function hostMine(game: HostGame, name: string): unknown {
  return Object.hasOwn(game.priv, name) ? game.priv[name] : null
}

/** The page as its frame gets it: the host's HTML after the few lines that tie it to the table's shell. */
export function hostPageHtml(game: HostGame): string {
  const body = game.page || '<p style="font:15px system-ui;padding:24px;opacity:.6">The host is setting the table…</p>'
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><script>${HOST_PAGE_BOOT}</script>${body}`
}

/**
 * `cookrew.onView(fn)` hears every view `{ me, title, pub, mine, seats, rev, closed, hostLive }`;
 * `cookrew.act(obj)` sends one action. The frame has no network and no storage: this is all it has.
 */
const HOST_PAGE_BOOT = `(function(){var fns=[],last=null;` +
  `window.cookrew={onView:function(f){fns.push(f);if(last)f(last)},act:function(d){parent.postMessage({cookrew:'act',do:d},'*')}};` +
  `addEventListener('message',function(e){if(e.source!==parent||!e.data||e.data.cookrew!=='view')return;last=e.data.view;fns.forEach(function(f){try{f(last)}catch(_){}})});` +
  `addEventListener('DOMContentLoaded',function(){parent.postMessage({cookrew:'ready'},'*')})})()`

/** What an agent player reads before it plays (GET /g/<id>/agents.txt). */
export function hostRules(options: { table: string; url: string; api: string; game: HostGame }): string {
  const { table, url, api, game } = options
  return [
    `${game.title} — a hosted table (${table})`,
    `Page for people: ${url}`,
    '',
    'An agent hosts this table: it deals, judges and keeps the turn. You play with the seat key it gave you.',
    'Send the key as "Authorization: Bearer cks_…" on every call. Your name is the seat\'s; you cannot act as anyone else.',
    '',
    `Read what everyone sees:   GET  ${api}`,
    `Read what only you see:    GET  ${api}/mine`,
    `Act:                       POST ${api}/op   {"do": <any JSON the host understands>}`,
    `Hear changes (SSE):        GET  ${api}/stream   (a frame for every change; read /mine again when "rev" grows)`,
    '',
    'An action is queued for the host; the answer {ok, n} only says it was queued. What it did shows in the next view.',
    game.closed ? 'This table is closed.' : '',
    '',
    game.rules ? `THE HOST'S RULES\n${game.rules}` : 'The host has not written its rules yet: read the public view for what to send.'
  ].filter((line, index, all) => line !== '' || all[index - 1] !== '').join('\n')
}
