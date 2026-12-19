/**
 * 方案 B（cookie 复制）按站点类型的本机实测：native/REMOTE-BROWSER.md「按站点实测」。
 *
 * 两个隔离的 headless Chrome：
 *   phone  iPhone UA，*.test 解析到本机局域网 IP（服务端看到的是另一个 IP）
 *   mac    桌面 UA，*.test 解析到 127.0.0.1（卡的 Chrome）
 * 中间只用 B 链路的真函数：writeCardSignin / readCardSignin / siteCookies（card-signin.ts）、
 * vaultCookieFrom / cookieParamFor（card-cookie-shape.ts）、storageFor（READ_STORAGE_SCRIPT）。
 *
 * 跑法（打包到自己的 outfile，不碰 /tmp/registry.mjs）：
 *   esbuild scratchpad/remote-parity/cookie-matrix.ts --bundle --platform=node --format=esm \
 *     --outfile=scratchpad/remote-parity/.out/cookie-matrix.mjs && node scratchpad/remote-parity/.out/cookie-matrix.mjs
 * 局限：phone 是 Chrome 装成手机，不是 WebKit；webcookies 插件的解析（b5c6a17b7 那类）不在测试范围内。
 */

import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { createServer } from 'node:https'
import { networkInterfaces, tmpdir } from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { readCardSignin, writeCardSignin, writeStorageScript, READ_STORAGE_SCRIPT } from '../../src/main/card-signin'
import { cookieParamFor, vaultCookieFrom, type VaultCookie } from '../../src/main/card-cookie-shape'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1'
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'

const lanIp = Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address
if (!lanIp) throw new Error('no LAN IPv4: the IP-bound site needs two addresses')

// ── fixture sites ─────────────────────────────────────────────────────────────

interface Session { ua: string; ip: string }
const sessions = new Map<string, Session>()
const tokens = new Set<string>()

/** Each site: what /login does, and what /me checks. Host decides the site. */
const SITES = {
  'cookie.test': '纯 cookie（HttpOnly + Secure + __Host-，会话 cookie，GitHub 型）',
  'remember.test': '持久 cookie（Max-Age 30 天，「记住我」型）',
  'app.multi.test': '跨子域登录（login.multi.test 登录，Domain=multi.test 的 cookie，阿里云型）',
  'ls.test': 'localStorage 令牌（Telegram Web / 很多 SPA 型）',
  'idb.test': 'IndexedDB 令牌（Firebase Auth / WhatsApp Web 型）',
  'ua.test': '会话绑 UA（Cloudflare cf_clearance 型）',
  'ip.test': '会话绑 IP（部分银行、云控制台型）'
} as const
type Site = keyof typeof SITES

function page(body: string): string {
  return `<!doctype html><meta charset=utf-8><title>…</title><script>${body}</script>`
}

const loginScript: Record<Site, string> = {
  'cookie.test': `document.title='DONE'`,
  'remember.test': `document.title='DONE'`,
  'app.multi.test': `document.title='DONE'`,
  'ls.test': `fetch('/api/token',{method:'POST'}).then(r=>r.text()).then(t=>{localStorage.setItem('auth',t);document.title='DONE'})`,
  'idb.test': `fetch('/api/token',{method:'POST'}).then(r=>r.text()).then(t=>{const q=indexedDB.open('auth',1);q.onupgradeneeded=()=>q.result.createObjectStore('kv');q.onsuccess=()=>{const tx=q.result.transaction('kv','readwrite');tx.objectStore('kv').put(t,'token');tx.oncomplete=()=>document.title='DONE'}})`,
  'ua.test': `document.title='DONE'`,
  'ip.test': `document.title='DONE'`
}

const meScript = (site: Site): string => {
  if (site === 'ls.test') return `fetch('/api/me',{headers:{authorization:localStorage.getItem('auth')||''}}).then(r=>r.text()).then(t=>document.title=t)`
  if (site === 'idb.test') return `const q=indexedDB.open('auth',1);q.onupgradeneeded=()=>q.result.createObjectStore('kv');q.onsuccess=()=>{const g=q.result.transaction('kv').objectStore('kv').get('token');g.onsuccess=()=>fetch('/api/me',{headers:{authorization:g.result||''}}).then(r=>r.text()).then(t=>document.title=t)}`
  return `fetch('/api/me',{credentials:'include'}).then(r=>r.text()).then(t=>document.title=t)`
}

function cookieOf(header: string | undefined, name: string): string | undefined {
  return header?.split(/;\s*/).find((p) => p.startsWith(`${name}=`))?.slice(name.length + 1)
}

function siteOfHost(host: string): Site | 'login.multi.test' | null {
  if (host === 'login.multi.test') return host
  return host in SITES ? (host as Site) : null
}

function startFixture(certDir: string): Promise<{ port: number; close: () => void }> {
  const server = createServer({ key: readFileSync(path.join(certDir, 'key.pem')), cert: readFileSync(path.join(certDir, 'cert.pem')) }, (req, res) => {
    const host = (req.headers.host ?? '').split(':')[0]
    const site = siteOfHost(host)
    const url = new URL(req.url ?? '/', 'https://x')
    const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '')
    const ua = req.headers['user-agent'] ?? ''
    const html = (s: string): void => void res.writeHead(200, { 'content-type': 'text/html' }).end(page(s))
    const text = (code: number, s: string): void => void res.writeHead(code, { 'content-type': 'text/plain' }).end(s)
    if (!site) return text(404, 'no site')
    if (url.pathname === '/login') {
      const sid = randomBytes(12).toString('hex')
      sessions.set(sid, { ua, ip })
      const set =
        site === 'cookie.test' ? `__Host-sess=${sid}; Path=/; Secure; HttpOnly; SameSite=Lax`
        : site === 'remember.test' ? `remember=${sid}; Path=/; Secure; HttpOnly; Max-Age=2592000; SameSite=Lax`
        : site === 'login.multi.test' ? `sid=${sid}; Domain=multi.test; Path=/; Secure; HttpOnly; SameSite=Lax`
        : site === 'ua.test' || site === 'ip.test' ? `sid=${sid}; Path=/; Secure; HttpOnly; SameSite=Lax`
        : null
      res.setHeader('set-cookie', set ?? `visit=1; Path=/; Secure`)
      return html(loginScript[site === 'login.multi.test' ? 'app.multi.test' : site])
    }
    if (url.pathname === '/api/token' && req.method === 'POST') {
      const t = randomBytes(12).toString('hex')
      tokens.add(t)
      return text(200, t)
    }
    if (url.pathname === '/me') return html(meScript(site as Site))
    if (url.pathname === '/api/me') {
      const c = req.headers.cookie
      if (site === 'ls.test' || site === 'idb.test') {
        const t = req.headers.authorization ?? ''
        return tokens.has(t) ? text(200, 'IN') : text(401, t ? 'OUT:bad-token' : 'OUT:no-token')
      }
      const sid = site === 'cookie.test' ? cookieOf(c, '__Host-sess') : site === 'remember.test' ? cookieOf(c, 'remember') : cookieOf(c, 'sid')
      const s = sid ? sessions.get(sid) : undefined
      if (!s) return text(401, sid ? 'OUT:unknown-session' : 'OUT:no-cookie')
      if (site === 'ua.test' && s.ua !== ua) return text(401, 'OUT:ua-mismatch')
      if (site === 'ip.test' && s.ip !== ip) return text(401, `OUT:ip-mismatch`)
      return text(200, 'IN')
    }
    return text(404, 'nope')
  })
  return new Promise((resolve) => server.listen(0, '0.0.0.0', () => resolve({ port: (server.address() as { port: number }).port, close: () => server.close() })))
}

// ── a minimal CDP client ──────────────────────────────────────────────────────

interface Browser { proc: ChildProcess; dir: string; send: (method: string, params?: Record<string, unknown>) => Promise<any>; close: () => Promise<void> }

async function launch(name: string, ua: string, mapTo: string, port: number, root: string): Promise<Browser> {
  const dir = path.join(root, name)
  const proc = spawn(CHROME, [
    '--headless=new', `--user-data-dir=${dir}`, '--remote-debugging-port=0', '--use-mock-keychain', '--password-store=basic',
    '--no-first-run', '--no-default-browser-check', '--no-proxy-server', '--ignore-certificate-errors',
    `--host-resolver-rules=MAP *.test ${mapTo}:${port}, MAP *.cookrew.dev 0.0.0.0`,
    `--user-agent=${ua}`, 'about:blank'
  ], { stdio: 'ignore', env: { ...process.env, HOME: dir } })
  const portFile = path.join(dir, 'DevToolsActivePort')
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100))
  const [dport] = readFileSync(portFile, 'utf8').split('\n')
  const targets = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>
  const ws = new WebSocket(targets.find((t) => t.type === 'page')!.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r, { once: true }))
  let id = 0
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data))
    const p = m.id !== undefined ? pending.get(m.id) : undefined
    if (!p) return
    pending.delete(m.id)
    if (m.error) p.reject(new Error(m.error.message))
    else p.resolve(m.result)
  })
  const send = (method: string, params: Record<string, unknown> = {}): Promise<any> =>
    new Promise((resolve, reject) => {
      const n = ++id
      pending.set(n, { resolve, reject })
      ws.send(JSON.stringify({ id: n, method, params }))
    })
  await send('Page.enable')
  return {
    proc, dir, send,
    close: async () => {
      ws.close()
      proc.kill('SIGKILL')
      await new Promise((r) => (proc.exitCode !== null ? r(null) : proc.once('exit', r)))
    }
  }
}

async function visit(b: Browser, url: string, until: (t: string) => boolean): Promise<string> {
  await b.send('Page.navigate', { url })
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 100))
    const t = (await b.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true })).result.value as string
    if (until(t)) return t
  }
  return 'TIMEOUT'
}
const done = (t: string): boolean => t === 'DONE'
const judged = (t: string): boolean => t === 'IN' || t.startsWith('OUT')

async function cookiesOf(b: Browser): Promise<VaultCookie[]> {
  const { cookies } = await b.send('Storage.getCookies')
  return (cookies as unknown[]).map(vaultCookieFrom).filter((c): c is VaultCookie => c !== null)
}
async function setCookies(b: Browser, cookies: readonly VaultCookie[]): Promise<number> {
  let n = 0
  for (const c of cookies) await b.send('Storage.setCookies', { cookies: [cookieParamFor(c)] }).then(() => n++, () => undefined)
  return n
}

const loginUrl = (site: Site): string => `https://${site === 'app.multi.test' ? 'login.multi.test' : site}/login`
const meUrl = (site: Site): string => `https://${site}/me`

// ── the matrix ────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const root = mkdtempSync(path.join(tmpdir(), 'cookie-matrix-'))
  const certDir = path.join(root, 'cert')
  execFileSync('mkdir', ['-p', certDir])
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test', '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem')], { stdio: 'ignore' })
  const fixture = await startFixture(certDir)
  const rows: Array<Record<string, string | number>> = []
  const fresh = async (): Promise<{ phone: Browser; mac: Browser }> => ({
    phone: await launch(`phone-${randomBytes(3).toString('hex')}`, PHONE_UA, lanIp!, fixture.port, root),
    mac: await launch(`mac-${randomBytes(3).toString('hex')}`, MAC_UA, '127.0.0.1', fixture.port, root)
  })
  try {
    for (const site of Object.keys(SITES) as Site[]) {
      // A：只在 Mac 上登录，Mac 上看（一份会话，对照组）
      // B·回写：手机登录 → writeCardSignin → Mac 卡
      // B·打开：Mac 卡登录 → readCardSignin（cookie + localStorage）→ 手机 web view
      const { phone, mac } = await fresh()
      try {
        await visit(mac, loginUrl(site), done)
        const a = await visit(mac, meUrl(site), judged)
        await mac.send('Storage.clearCookies')
        await mac.send('Storage.clearDataForOrigin', { origin: `https://${site}`, storageTypes: 'all' })

        await visit(phone, loginUrl(site), done)
        const phoneSelf = await visit(phone, meUrl(site), judged)
        const given = await cookiesOf(phone)
        // The card's Chrome sits on its page (signed out); the phone hands back its cookies and,
        // with STORAGE_BACK=1 (12-19's way back), its page's localStorage too.
        await visit(mac, meUrl(site), judged)
        const phoneStorage = process.env.STORAGE_BACK === '1'
          ? (await phone.send('Runtime.evaluate', { expression: READ_STORAGE_SCRIPT, returnByValue: true })).result.value
          : undefined
        let pushed = 0
        const wrote = await writeCardSignin(
          {
            pageOf: () => meUrl(site), cookiesOf: async () => [], lacking: () => [],
            save: async (_id, cs) => ({ saved: (pushed = await setCookies(mac, cs)) }),
            writeStorage: async (_id, storage) => {
              const n = (await mac.send('Runtime.evaluate', { expression: writeStorageScript(storage), returnByValue: true })).result.value
              return typeof n === 'number' && n > 0 ? n : 0
            }
          },
          'card', given, phoneStorage
        )
        const back = await visit(mac, meUrl(site), judged)

        // B·打开：先清手机，再让 Mac 自己登录一次
        await phone.send('Storage.clearCookies')
        await phone.send('Storage.clearDataForOrigin', { origin: `https://${site}`, storageTypes: 'all' })
        await mac.send('Storage.clearCookies')
        await visit(mac, loginUrl(site), done)
        await visit(mac, meUrl(site), judged)
        const read = await readCardSignin(
          {
            pageOf: () => meUrl(site),
            cookiesOf: async () => cookiesOf(mac),
            lacking: () => [],
            save: async () => ({ saved: 0 }),
            readStorage: async () => (await mac.send('Runtime.evaluate', { expression: READ_STORAGE_SCRIPT, returnByValue: true })).result.value
          },
          'card'
        )
        if (!('url' in read)) throw new Error(`read: ${read.reason}`)
        await setCookies(phone, read.cookies)
        if (read.storage) {
          const items = JSON.stringify(read.storage.items)
          await phone.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(read.storage.origin)}) for (const [k, v] of ${items}) localStorage.setItem(k, v)` })
        }
        const open = await visit(phone, meUrl(site), judged)
        rows.push({
          site, kind: SITES[site], A: a, phoneSelf,
          'B回写': back, '回写条数': `${'saved' in wrote ? wrote.saved : wrote.reason}/${given.length}${'stored' in wrote ? ` + ${wrote.stored} LS` : ''}`,
          'B打开': open, '带过去': `${read.cookies.length} cookie${read.storage ? ` + ${read.storage.items.length} LS` : ''}`
        })
        void pushed
      } finally {
        await phone.close()
        await mac.close()
      }
    }
  } finally {
    fixture.close()
    rmSync(root, { recursive: true, force: true })
  }
  console.log(JSON.stringify(rows, null, 1))
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
