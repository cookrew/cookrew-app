import { opsUserKey, type OpsUsage } from '../../src/shared/ops'
import type { OpsAuditEntry } from './ops-audit'
import type { OpsSummary, OpsUser } from './ops-view'
import { esc } from './site-shell'

/**
 * THE OPS PAGE'S HTML (ops-page.ts serves it). Plain and dense, no script:
 * sorting is a link (?sort=&dir=), the table scrolls sideways on a phone.
 * Everything in it is already in the two reads (ops-view.ts, the gateway's
 * answer) and the audit tail; esc() on every value.
 */

export const SORT_KEYS = ['user', 'registered', 'seen', 'sandbox', 'today', 'cost30'] as const
export type SortKey = (typeof SORT_KEYS)[number]
export interface Sort {
  readonly key: SortKey
  readonly dir: 'asc' | 'desc'
}

export interface OpsRow extends OpsUser {
  readonly todayCredits: number
  readonly credits30: number
}

export interface OpsPageData {
  readonly summary: OpsSummary
  readonly rows: readonly OpsRow[]
  readonly usage: OpsUsage | null
  readonly audit: readonly OpsAuditEntry[]
  readonly sort: Sort
  readonly viewer: string
}

const TZ = 'Asia/Shanghai'
const when = (at: number | null): string =>
  at === null
    ? '—'
    : new Date(at).toLocaleString('en-GB', { timeZone: TZ, year: '2-digit', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
const yuan = (credits: number, usage: OpsUsage | null): string => (usage === null ? '—' : `¥${(credits / usage.creditsPerCny).toFixed(2)}`)
const pct = (part: number, whole: number): string => (whole <= 0 ? '—' : `${Math.round((part / whole) * 100)}%`)

/** Joins each user with today's credits and the sum over today and the kept days. */
export function rowsOf(users: readonly OpsUser[], usage: OpsUsage | null): OpsRow[] {
  return users.map((user) => {
    const today = usage?.today.users[user.username] ?? 0
    const key = opsUserKey(user.username)
    const past = (usage?.history ?? []).reduce((total, day) => total + (day.users[key] ?? 0), 0)
    return { ...user, todayCredits: today, credits30: today + past }
  })
}

const SANDBOX_ORDER: Record<string, number> = { ready: 5, joined: 4, starting: 3, queued: 2, ending: 1 }
const sortValue = (row: OpsRow, key: SortKey): number | string => {
  if (key === 'user') return row.username
  if (key === 'registered') return row.createdAt
  if (key === 'seen') return row.lastSeenAt ?? 0
  if (key === 'sandbox') return row.sandbox === null ? 0 : (SANDBOX_ORDER[row.sandbox.state] ?? 0)
  if (key === 'today') return row.todayCredits
  return row.credits30
}

export function sortRows(rows: readonly OpsRow[], sort: Sort): OpsRow[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const x = sortValue(a, sort.key)
    const y = sortValue(b, sort.key)
    return (x < y ? -1 : x > y ? 1 : 0) * sign || a.username.localeCompare(b.username)
  })
}

export function readSort(params: URLSearchParams): Sort {
  const key = SORT_KEYS.find((k) => k === params.get('sort')) ?? 'seen'
  return { key, dir: params.get('dir') === 'asc' ? 'asc' : 'desc' }
}

const CSS = `
:root{color-scheme:light dark;--fg:#1c1c1e;--mute:#6b6b70;--line:#e3e3e6;--bg:#fff;--chip:#f2f2f4;--warn:#b54708;--hot:#b42318}
@media (prefers-color-scheme:dark){:root{--fg:#ececef;--mute:#9a9aa2;--line:#2c2c31;--bg:#121214;--chip:#1e1e22;--warn:#f79009;--hot:#f97066}}
*{box-sizing:border-box}body{margin:0;font:13px/1.4 -apple-system,system-ui,sans-serif;color:var(--fg);background:var(--bg)}
main{max-width:1200px;margin:0 auto;padding:16px}h1{font-size:17px;margin:0 0 12px}h2{font-size:13px;margin:22px 0 6px;color:var(--mute);text-transform:uppercase;letter-spacing:.04em}
.strip{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}.tile{background:var(--chip);border-radius:8px;padding:8px 10px}
.tile b{display:block;font-size:18px;font-variant-numeric:tabular-nums}.tile span{color:var(--mute);font-size:12px}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{padding:5px 8px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap}th a{color:inherit;text-decoration:none}th a.on{text-decoration:underline}
td.n,th.n{text-align:right}.mute{color:var(--mute)}.warn{color:var(--warn)}.hot{color:var(--hot);font-weight:600}.note{color:var(--mute);margin:6px 0}
`

const HEADERS: readonly { key: SortKey | null; label: string; numeric?: boolean }[] = [
  { key: 'user', label: 'User' },
  { key: 'registered', label: 'Registered' },
  { key: 'seen', label: 'Last seen' },
  { key: null, label: 'Devices', numeric: true },
  { key: null, label: 'App' },
  { key: 'sandbox', label: 'Sandbox' },
  { key: null, label: 'Rooms own/in' },
  { key: 'today', label: 'Today', numeric: true },
  { key: 'cost30', label: '30-day ¥', numeric: true }
]

function head(sort: Sort): string {
  return HEADERS.map(({ key, label, numeric }) => {
    const cls = numeric === true || key === 'today' || key === 'cost30' ? ' class="n"' : ''
    if (key === null) return `<th${cls}>${esc(label)}</th>`
    const on = sort.key === key
    const dir = on && sort.dir === 'desc' ? 'asc' : 'desc'
    return `<th${cls}><a${on ? ' class="on"' : ''} href="?sort=${key}&amp;dir=${dir}">${esc(label)}${on ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : ''}</a></th>`
  }).join('')
}

function row(r: OpsRow, usage: OpsUsage | null): string {
  const share = usage === null ? 0 : r.todayCredits / usage.userDailyCredit
  const todayCls = share >= 0.9 ? 'hot' : share >= 0.5 ? 'warn' : ''
  const sandbox = r.sandbox === null ? '<span class="mute">—</span>' : `${esc(r.sandbox.state)} · ${esc(r.sandbox.provider)} · ends ${esc(when(r.sandbox.endsAt))}`
  const today = usage === null ? '—' : `${pct(r.todayCredits, usage.userDailyCredit)} · ${yuan(r.todayCredits, usage)}`
  return `<tr><td>${esc(r.username)}</td><td>${esc(when(r.createdAt))}</td><td>${esc(when(r.lastSeenAt))}</td><td class="n">${r.devices}</td>
<td>${esc(r.appVersion ?? '—')}</td><td>${sandbox}</td><td>${r.roomsOwned}/${r.roomsMember}</td><td class="n ${todayCls}">${today}</td><td class="n">${yuan(r.credits30, usage)}</td></tr>`
}

function strip(data: OpsPageData): string {
  const { summary, usage } = data
  const tile = (value: string, label: string, cls = ''): string => `<div class="tile"><b class="${cls}">${esc(value)}</b><span>${esc(label)}</span></div>`
  const providers = summary.sandboxes.providers.map((p) => tile(`${p.live} / ${p.capacity}`, `sandboxes · ${p.provider}`, p.live >= p.capacity ? 'hot' : ''))
  const global = usage === null ? [tile('—', 'model spend unavailable')] : [
    tile(`${pct(usage.today.global, usage.globalDailyCredit)} · ${yuan(usage.today.global, usage)}`, `today, of ¥${(usage.globalDailyCredit / usage.creditsPerCny).toFixed(0)} cap`, usage.today.global >= usage.globalDailyCredit * 0.9 ? 'hot' : ''),
    tile(yuan(usage.today.global + usage.history.reduce((t, d) => t + d.global, 0), usage), 'model cost, 30 days')
  ]
  return `<div class="strip">${[
    tile(String(summary.registered), 'registered'),
    tile(`${summary.seen.d1} · ${summary.seen.d7} · ${summary.seen.d30}`, 'seen 1 · 7 · 30 days'),
    ...providers,
    ...global
  ].join('')}</div>`
}

function historyNote(usage: OpsUsage | null): string {
  if (usage === null) return '<p class="note">The model gateway did not answer: spend columns are empty.</p>'
  const days = usage.history.length + 1
  return days >= 30 ? '' : `<p class="note">30-day figures hold ${days} day${days === 1 ? '' : 's'} so far: the gateway keeps history from ${esc(usage.historySince ?? usage.today.day)}.</p>`
}

function auditList(entries: readonly OpsAuditEntry[]): string {
  if (entries.length === 0) return '<p class="note">No reads recorded yet.</p>'
  const rows = entries
    .map((e) => `<tr><td>${esc(when(e.at))}</td><td>${esc(e.by)}</td><td>${esc(e.route)}</td><td>${e.page === undefined ? '' : `page ${e.page}`}${e.user === undefined ? '' : esc(e.user)}</td></tr>`)
    .join('')
  return `<div class="scroll"><table><thead><tr><th>When</th><th>Who</th><th>Read</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
}

export function renderOpsPage(data: OpsPageData): string {
  const rows = sortRows(data.rows, data.sort).map((r) => row(r, data.usage)).join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Cookrew ops</title><style>${CSS}</style></head><body><main>
<h1>Cookrew ops <span class="mute">· ${esc(data.viewer)} · ${esc(when(data.summary.at))} (UTC+8)</span></h1>
${strip(data)}
<h2>Users (${data.rows.length})</h2>${historyNote(data.usage)}
<div class="scroll"><table><thead><tr>${head(data.sort)}</tr></thead><tbody>${rows}</tbody></table></div>
<h2>Recent ops reads</h2>${auditList(data.audit)}
</main></body></html>`
}
