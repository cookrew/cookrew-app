/**
 * REMOTE DESKTOP, END TO END, ON THE RELEASES THEMSELVES.
 *
 * One account on a local, unmodified registry, and its machines as they ship:
 *
 *   linux-host    the official Linux archive's native app on an X screen (Docker,
 *                 Xvfb) with one red window, and a screen://main card
 *   linux-viewer  the same archive's daemon, its owner link driven from here
 *                 (remote-desktop-e2e/owner-bridge.mjs), as the app would drive it
 *   mac           with --mac: the Mac bundle's daemon, isolated, as a viewer and
 *                 as a host with a screen://main card of this Mac
 *
 * Each check opens a host's remote desktop from a viewer the way the app does:
 * the machine key from machine-guest:boot, the host's fleet, then the card's
 * live stream through machine-guest:fetch (sealed, over the relay). It passes
 * only on a whole JPEG of the host's screen, saved to the out folder. A host that
 * refuses says why (BLOCKED, with its words); a stream that says nothing FAILS.
 *
 *   npx vite-node scripts/remote-desktop-e2e.ts -- --linux <Cookrew-x.y.z-linux-x64 dir> \
 *     [--mac /Applications/Cookrew.app] [--out <dir>] [--allow-blocked]
 *
 * Get the archive with `gh release download vX.Y.Z --pattern 'Cookrew-*-linux-x64.tar.gz'`
 * and unpack it. Needs Docker that runs linux/amd64. Exit 0: every check PASS.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { DoorStore } from '../registry/src/doors'
import { IdentityService } from '../registry/src/identity'
import { TransparencyLog } from '../registry/src/log'
import { createRegistry } from '../registry/src/server'
import { StarStore } from '../registry/src/stars'
import { RegistryStore } from '../registry/src/store'
import { createV2 } from '../registry/src/v2-routes'
import { mintDeviceKey, deviceIdFor, type AccountFile } from '../src/main/account-v2'
import { decodeLine } from '../src/main/daemon/owner-link'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE = path.join(HERE, 'remote-desktop-e2e')
const IMAGE = 'cookrew-remote-desktop-e2e:1'
const PASSWORD = 'correct horse battery staple'
const CARD_WAIT_MS = 120_000
const STREAM_MS = 20_000

type Verdict = { readonly label: string; readonly result: 'PASS' | 'BLOCKED' | 'FAIL'; readonly said: string }

function args(): { linux: string; mac: string | null; out: string; allowBlocked: boolean } {
  const argv = process.argv.slice(2).filter((a) => a !== '--')
  const value = (name: string): string | null => {
    const at = argv.indexOf(name)
    return at >= 0 && argv[at + 1] ? path.resolve(argv[at + 1]) : null
  }
  const linux = value('--linux')
  if (linux === null || !existsSync(path.join(linux, 'cookrewd')) || !existsSync(path.join(linux, 'cookrew'))) {
    throw new Error('--linux must name an unpacked Cookrew-<version>-linux-x64 folder (cookrew and cookrewd in it)')
  }
  const mac = value('--mac')
  if (mac !== null && !existsSync(path.join(mac, 'Contents/MacOS/cookrewd'))) throw new Error('--mac must name a Cookrew.app')
  return { linux, mac, out: value('--out') ?? mkdtempSync(path.join(tmpdir(), 'cookrew-rd-e2e-')), allowBlocked: argv.includes('--allow-blocked') }
}

const listen = (server: Server, host: string): Promise<{ origin: string; port: number; close(): Promise<void> }> =>
  new Promise((resolve) =>
    server.listen(0, host, () => {
      const port = (server.address() as AddressInfo).port
      resolve({
        origin: `http://127.0.0.1:${port}`,
        port,
        close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()) })
      })
    })
  )

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const redact = (text: string): string => text.replaceAll(/[A-Za-z0-9_-]{28,}/g, '[value]')

/** A daemon's owner link, from either end of a pipe: invoke, and a guest call answered on a port. */
function ownerLink(input: Readable, output: Writable) {
  const waiting = new Map<number, (frame: { ok: boolean; value: unknown }) => void>()
  const ports = new Map<number, (data: Record<string, unknown>) => void>()
  const opening = new Map<string, (port: number) => void>()
  let next = 0
  createInterface({ input }).on('line', (line) => {
    let frame: { t: string; id: number; channel: string; args: never[]; ok: boolean; value: unknown }
    try { frame = decodeLine(line) as typeof frame } catch { return }
    if (frame.t === 'result') waiting.get(frame.id)?.(frame)
    if (frame.t !== 'event') return
    if (frame.channel === '$port:open' && frame.args[1] === 'machine-guest:port') opening.get((frame.args[2] as { nonce: string }).nonce)?.(frame.args[0])
    if (frame.channel === '$port:message') ports.get(frame.args[0])?.(frame.args[1])
  })
  const send = (frame: unknown): void => void output.write(`${JSON.stringify(frame)}\n`)
  const invoke = (channel: string, ...rest: unknown[]): Promise<any> =>
    new Promise((resolve, reject) => {
      const id = ++next
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`${channel}: no answer`)) }, 15_000)
      waiting.set(id, (frame) => {
        clearTimeout(timer)
        waiting.delete(id)
        frame.ok ? resolve(frame.value) : reject(new Error(`${channel}: refused`))
      })
      send({ t: 'invoke', id, channel, args: rest })
    })
  /** A host's card's live stream through the guest door, for ms: its first JPEG, or what the host said instead. */
  const watch = (host: string, key: string, card: string, ms: number): Promise<{ status?: number; jpeg?: Buffer; said: string[]; events: string[] }> =>
    new Promise((resolve) => {
      const nonce = `watch-${++next}`
      let port: number | undefined
      let status: number | undefined
      let text = ''
      opening.set(nonce, (opened) => {
        port = opened
        opening.delete(nonce)
        ports.set(opened, (data) => {
          if (data.t === 'head') status = data.status as number
          if (data.t === 'chunk') text += Buffer.from(data.data as Uint8Array).toString()
        })
      })
      setTimeout(() => {
        opening.delete(nonce)
        if (port !== undefined) { ports.delete(port); send({ t: 'send', channel: '$port:close', args: [port] }) }
        const events = [...text.matchAll(/^event: (\w+)/gm)].map((m) => m[1])
        let jpeg: Buffer | undefined
        const said: string[] = []
        const messages: unknown[] = []
        for (const [, kind, data] of text.matchAll(/^event: (\w+)\r?\ndata: (.+)$/gm)) {
          try {
            const parsed = JSON.parse(data)
            if (kind === 'f' || kind === 'm') messages.push(typeof parsed === 'string' ? JSON.parse(parsed) : parsed)
            if (kind === 'c' && Array.isArray(parsed)) messages.push(JSON.parse(parsed[1]))
            if (kind === 'b') messages.push(parsed)
          } catch { /* a line that is not a message */ }
        }
        for (const m of messages as Record<string, any>[]) {
          if (m?.t === 'frame' && jpeg === undefined) {
            const bytes = Buffer.from(String(m.data ?? '').replace(/^data:[^,]+,/, ''), 'base64')
            if (bytes.length > 512 && bytes[0] === 0xff && bytes[1] === 0xd8) jpeg = bytes
          }
          if (m?.t === 'error' && m.msg) said.push(String(m.msg))
          if (m?.t === 'status' && m.state === 'offline') said.push(String(m.message ?? m.remote?.detail ?? m.remote?.id ?? 'offline'))
        }
        resolve({ status, jpeg, said: [...new Set(said)], events })
      }, ms)
      const route = `api/socket-bridge?path=${encodeURIComponent(`/api/browser/${card}/stream?w=1280&h=800`)}&v=2`
      const url = `cookrew-machine://${host}/api/m/${host}/${route}`
      send({ t: 'send', channel: 'machine-guest:fetch', args: [{ url, method: 'GET', headers: { authorization: `Bearer ${key}`, accept: 'text/event-stream' } }, nonce] })
    })
  return { invoke, watch }
}

type Link = ReturnType<typeof ownerLink>

async function main(): Promise<number> {
  const opts = args()
  mkdirSync(opts.out, { recursive: true })
  const base = mkdtempSync(path.join(tmpdir(), 'crrd-'))
  const children: ChildProcess[] = []
  const containers: string[] = []
  const logs: string[] = []
  // The registry, and a door to it the containers reach (host.docker.internal). On a Mac Docker
  // brings that to loopback; on a Linux runner it is the bridge's address, so it listens there too.
  const state = path.join(base, 'registry')
  mkdirSync(state)
  const site = await listen(createRegistry({
    store: new RegistryStore(state), log: new TransparencyLog(state), identity: new IdentityService(state),
    doors: new DoorStore(state, { allowPrivate: true }), stars: new StarStore(state), origin: 'https://cookrew.dev',
    v2: createV2(state, { secondStep: 'legacy' })
  }), '127.0.0.1')
  const door = await listen(createServer((req, res) => {
    const upstream = request(site.origin + req.url, { method: req.method, headers: { ...req.headers, host: new URL(site.origin).host } }, (inside) => {
      res.writeHead(inside.statusCode ?? 502, inside.headers)
      inside.pipe(res)
    })
    upstream.on('error', () => res.destroy())
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  }), process.platform === 'darwin' ? '127.0.0.1' : '0.0.0.0')
  const inDocker = `http://host.docker.internal:${door.port}`
  const verdicts: Verdict[] = []
  try {
    console.log(`out: ${opts.out}`)
    execFileSync('docker', ['build', '--quiet', '--platform', 'linux/amd64', '-t', IMAGE, FIXTURE], { stdio: ['ignore', 'ignore', 'inherit'] })

    // ── one account, its desktops, each trusted as a machine (the password at sign-in) ──
    const names = ['Linux host', 'Linux viewer', ...(opts.mac ? ['Mac'] : [])]
    const machines = names.map((name) => {
      const keys = mintDeviceKey()
      return { name, keys, id: deviceIdFor(keys.publicKeyJwk) }
    })
    const json = { 'content-type': 'application/json' }
    const asDevice = (m: (typeof machines)[number]) => ({ id: m.id, kind: 'desktop', name: m.name, jwk: m.keys.publicKeyJwk })
    const claimed = await fetch(`${site.origin}/v2/accounts`, { method: 'POST', headers: json, body: JSON.stringify({ username: 'owner', password: PASSWORD, device: asDevice(machines[0]) }) })
    const first = ((await claimed.json()) as { session: { token: string } }).session.token
    const sessions = [first]
    for (const m of machines.slice(1)) {
      const asked = (await (await fetch(`${site.origin}/v2/sessions`, { method: 'POST', headers: json, body: JSON.stringify({ username: 'owner', password: PASSWORD, device: asDevice(m) }) })).json()) as { pending: string; match: string }
      const { approval } = (await (await fetch(`${site.origin}/v2/sessions/${asked.pending}/approve`, { method: 'POST' })).json()) as { approval: string }
      await fetch(`${site.origin}/v2/me/approvals/${approval}`, { method: 'POST', headers: { ...json, authorization: `Bearer ${first}` }, body: JSON.stringify({ decision: 'approve', match: asked.match }) })
      sessions.push(((await (await fetch(`${site.origin}/v2/sessions/${asked.pending}`)).json()) as { token: string }).token)
    }
    for (const [i, m] of machines.entries()) {
      const auth = { ...json, authorization: `Bearer ${sessions[i]}` }
      const grant = await fetch(`${site.origin}/v2/me/device-grant/machine`, { method: 'POST', headers: auth, body: JSON.stringify({ password: PASSWORD }) })
      if (grant.status !== 201) throw new Error(`${m.name}: the registry gave no machine grant (${grant.status})`)
      await grant.body?.cancel()
      await (await fetch(`${site.origin}/v2/me/desktops/${m.id}`, { method: 'PUT', headers: auth, body: JSON.stringify({ name: m.name, workspaces: [] }) })).body?.cancel()
    }
    const accountFor = (i: number, registry: string): AccountFile => ({
      username: 'owner', deviceId: machines[i].id, kind: 'desktop', name: machines[i].name,
      privateKeyJwk: machines[i].keys.privateKeyJwk, publicKeyJwk: machines[i].keys.publicKeyJwk, registry,
      session: { token: sessions[i], exp: Date.now() + 3_600_000 }, unlock: null, lockAfterMs: 0,
      claimedAt: Date.now(), workspacesReachable: true, recoveryCodesSavedAt: null
    })

    // ── linux-host: the native app on its X screen ──
    const hostDir = path.join(base, 'linux-host')
    mkdirSync(hostDir)
    writeFileSync(path.join(hostDir, 'account.json'), JSON.stringify(accountFor(0, inDocker)), { mode: 0o600 })
    const hostName = `cookrew-rd-host-${process.pid}`
    containers.push(hostName)
    const docker = (name: string, extra: string[], command: string[], stdio: 'pipe' | 'ignore' = 'ignore') =>
      spawn('docker', ['run', '--rm', '-i', '--name', name, '--platform', 'linux/amd64', '--add-host=host.docker.internal:host-gateway',
        '--mount', `type=bind,src=${opts.linux},dst=/release,readonly`, ...extra, IMAGE, ...command], { stdio: [stdio === 'pipe' ? 'pipe' : 'ignore', stdio === 'pipe' ? 'pipe' : 'ignore', 'pipe'] })
    const host = docker(hostName, ['-e', `REGISTRY=${inDocker}`, '--mount', `type=bind,src=${hostDir},dst=/qa`, '--mount', `type=bind,src=${FIXTURE},dst=/fixture,readonly`], ['bash', '/fixture/host-linux.sh'])
    children.push(host)
    host.stderr?.on('data', (b) => logs.push(`linux-host: ${b}`))
    const hostApi = (method: string, route: string, body: unknown): any =>
      JSON.parse(execFileSync('docker', ['exec', hostName, 'sh', '-c',
        'IFS= read -r key < /qa/home/.cookrew/pairing-token; exec curl -fsS --max-time 12 -H "Authorization: Bearer $key" -H "Content-Type: application/json" -X "$1" --data "$3" "http://127.0.0.1:8639$2"',
        'api', method, route, JSON.stringify(body)], { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] }))

    // ── linux-viewer: the daemon, driven from here ──
    const viewerDir = path.join(base, 'linux-viewer')
    mkdirSync(path.join(viewerDir, 'cookrew'), { recursive: true })
    writeFileSync(path.join(viewerDir, 'cookrew', 'account.json'), JSON.stringify(accountFor(1, inDocker)), { mode: 0o600 })
    const viewerName = `cookrew-rd-viewer-${process.pid}`
    containers.push(viewerName)
    const env = (pairs: Record<string, string>): string[] => Object.entries(pairs).flatMap(([k, v]) => ['-e', `${k}=${v}`])
    const viewerProc = docker(viewerName, [
      '--mount', `type=bind,src=${viewerDir},dst=/qa`, '--mount', `type=bind,src=${FIXTURE},dst=/fixture,readonly`,
      ...env({
        PATH: '/usr/bin:/bin', HOME: '/qa/home', TMPDIR: '/tmp/', LANG: 'en_US.UTF-8', COOKREW_HOME: '/qa/cookrew',
        COOKREWD: '1', COOKREWD_PARENT_PIPE: '1', COOKREWD_OWNER_FD: '3', COOKREWD_USER_DATA: '/qa/userdata',
        COOKREWD_APP_ROOT: '/release/resources/app', COOKREW_MULTIPLEXER: 'direct', COOKREW_REGISTRY: inDocker,
        COOKREW_SITE: inDocker, COOKREW_INTERACTIVE_BROWSER: '0', COOKREW_TELEMETRY: '0'
      })
    ], ['/release/cookrewd', '/fixture/owner-bridge.mjs'], 'pipe')
    children.push(viewerProc)
    viewerProc.stderr?.on('data', (b) => logs.push(`linux-viewer: ${b}`))
    const viewer = ownerLink(viewerProc.stdout as Readable, viewerProc.stdin as Writable)

    // ── mac: the bundle's daemon, isolated ──
    let mac: Link | null = null
    if (opts.mac) {
      const slot = path.join(base, 'mac')
      const root = path.join(slot, 'cookrew')
      for (const d of [root, path.join(slot, 'home'), path.join(slot, 'data'), path.join(slot, 'tmp'), path.join(slot, 'work')]) mkdirSync(d, { recursive: true })
      writeFileSync(path.join(root, 'account.json'), JSON.stringify(accountFor(2, site.origin)), { mode: 0o600 })
      const resources = path.join(opts.mac, 'Contents/Resources/app')
      const child = spawn(path.join(opts.mac, 'Contents/MacOS/cookrewd'), [path.join(resources, 'out/daemon/index.js')], {
        cwd: slot,
        env: {
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', HOME: path.join(slot, 'home'), TMPDIR: `${path.join(slot, 'tmp')}/`,
          COOKREW_HOME: root, COOKREWD: '1', COOKREWD_PARENT_PIPE: '1', COOKREWD_OWNER_FD: '3', COOKREWD_USER_DATA: path.join(slot, 'data'),
          COOKREWD_APP_ROOT: resources, COOKREW_MULTIPLEXER: 'direct', COOKREW_REGISTRY: site.origin, COOKREW_SITE: site.origin,
          COOKREW_INTERACTIVE_BROWSER: '0', COOKREW_TELEMETRY: '0', COOKREW_MOBILE_PORT: '18955', COOKREW_MOBILE_HTTPS_PORT: '18959'
        },
        stdio: ['pipe', 'pipe', 'pipe', 'pipe']
      })
      children.push(child)
      child.stderr?.on('data', (b) => logs.push(`mac: ${b}`))
      mac = ownerLink(child.stdio[3] as Readable, child.stdio[3] as Writable)
      // The scene is set on the machine's own API, as the Linux host's is below: a workspace
      // and a card are routes for every door, and no channel of the window's stands beside them.
      const macApi = async (route: string, body: unknown): Promise<{ id?: string; slug?: string }> => {
        const key = readFileSync(path.join(root, 'pairing-token'), 'utf8').trim()
        const answer = await fetch(`http://127.0.0.1:18955${route}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify(body)
        })
        if (!answer.ok) throw new Error(`${route}: ${answer.status}`)
        return (await answer.json()) as { id?: string; slug?: string }
      }
      for (const stop = Date.now() + CARD_WAIT_MS; ; ) {
        try {
          const made = await macApi('/api/workspaces', { name: 'Remote desktop e2e', dir: path.join(slot, 'work') })
          if (made.id || made.slug) await macApi('/api/workspaces/switch', { id: made.id ?? null, slug: made.slug ?? null })
          await macApi('/api/nodes', { kind: 'browser', id: 'e2e-mac-screen', name: 'E2E Mac screen', url: 'screen://main', x: 0, y: 0, width: 720, height: 560 })
          break
        } catch {
          if (Date.now() > stop) throw new Error('The Mac daemon never answered on its own API')
          await wait(1000)
        }
      }
    }

    // ── the Linux host's card, once its app answers ──
    const until = Date.now() + CARD_WAIT_MS
    for (;;) {
      try {
        const made = hostApi('POST', '/api/workspaces', { name: 'Remote desktop e2e', dir: '/qa/workspace' })
        if (made.id || made.slug) hostApi('POST', '/api/workspaces/switch', { id: made.id ?? null, slug: made.slug ?? null })
        hostApi('POST', '/api/nodes', { kind: 'browser', id: 'e2e-linux-screen', name: 'E2E Linux screen', url: 'screen://main', x: 0, y: 0, width: 720, height: 560 })
        break
      } catch {
        if (Date.now() > until) throw new Error('The Linux host app never answered on its own API')
        await wait(1000)
      }
    }

    /** A viewer opens a host's remote desktop as the app does, and says what came. */
    const check = async (label: string, from: Link, hostIndex: number, card: string): Promise<void> => {
      const target = machines[hostIndex].id
      let key = ''
      const stop = Date.now() + CARD_WAIT_MS
      for (;;) {
        const boot = await from.invoke('machine-guest:boot', target).catch(() => null)
        const fleet = await from.invoke('zoom-fleet:fleet-of', target).catch(() => null)
        const cards = ((fleet?.workspaces ?? []) as { loose?: { id: string }[] }[]).flatMap((w) => w.loose ?? [])
        if (boot?.key && cards.some((c) => c.id === card)) {
          key = boot.key
          console.log(`${label}: the host runs ${fleet.machine?.appVersion ?? 'an unknown version'}`)
          break
        }
        if (Date.now() > stop) {
          verdicts.push({ label, result: 'FAIL', said: boot?.key ? 'the host card never appeared in its fleet' : 'no machine key for the host' })
          return
        }
        await wait(1000)
      }
      const seen = await from.watch(target, key, card, STREAM_MS)
      if (seen.jpeg) {
        const file = path.join(opts.out, `${label.replaceAll(/[^a-z0-9]+/gi, '-').toLowerCase()}.jpg`)
        writeFileSync(file, seen.jpeg)
        verdicts.push({ label, result: 'PASS', said: `${seen.jpeg.length} byte JPEG, ${file}` })
      } else if (seen.said.length > 0) {
        verdicts.push({ label, result: 'BLOCKED', said: seen.said.join(' / ') })
      } else {
        verdicts.push({ label, result: 'FAIL', said: `HTTP ${seen.status ?? 'none'}, events ${[...new Set(seen.events)].join(',') || 'none'}, no picture and no reason` })
      }
    }

    await check('Linux to Linux', viewer, 0, 'e2e-linux-screen')
    if (mac) {
      await check('Mac to Linux', mac, 0, 'e2e-linux-screen')
      await check('Linux to Mac', viewer, 2, 'e2e-mac-screen')
    }
  } catch (error) {
    verdicts.push({ label: 'fixture', result: 'FAIL', said: error instanceof Error ? error.message : String(error) })
  } finally {
    for (const v of verdicts) console.log(`${v.result.padEnd(7)} ${v.label}: ${v.said}`)
    if (verdicts.some((v) => v.result === 'FAIL')) {
      const hostLog = path.join(base, 'linux-host', 'linux.log')
      const tail = [...logs, existsSync(hostLog) ? readFileSync(hostLog, 'utf8') : '']
        .join('').split('\n').filter((l) => /error|fail|refus|screen|machine|seal/i.test(l)).slice(-30)
      console.log(redact(tail.join('\n')))
    }
    for (const child of children) child.stdin?.end()
    for (const name of containers) {
      try { execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 20_000 }) } catch { /* gone already */ }
    }
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
    await door.close()
    await site.close()
    rmSync(base, { recursive: true, force: true })
  }
  const failed = verdicts.some((v) => v.result === 'FAIL' || (v.result === 'BLOCKED' && !opts.allowBlocked))
  return failed ? 1 : 0
}

process.exitCode = await main()
