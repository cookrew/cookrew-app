/**
 * SIGNING IN PAIRS A COMPUTER, END TO END.
 *
 * A local, unmodified registry and two real cookrewds, on whatever system runs
 * this. A new account is made on the first with a password, its second step set up
 * in that same sign-in; the second signs in with the password, and the first says
 * yes to it. Nothing else is done by anybody. Each must then hold
 * a key for the other, taken over the sealed relay, and have no words to compare.
 *
 *   npm run daemon:build && npx vite-node scripts/pair-at-sign-in-e2e.ts
 *
 * See postmortem/2026-12-25-new-computer-signed-in-sees-no-other-computer.md.
 * Exit 0: both are in. The daemons are isolated: a home, a userData and ports of
 * their own, no herdr on their PATH, and no `openssl` on it either on Windows, as
 * on a person's PC: they have no certificate, and so no address card to file.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DoorStore } from '../registry/src/doors'
import { IdentityService } from '../registry/src/identity'
import { TransparencyLog } from '../registry/src/log'
import { createRegistry } from '../registry/src/server'
import { StarStore } from '../registry/src/stars'
import { RegistryStore } from '../registry/src/store'
import { createV2 } from '../registry/src/v2-routes'
import { deviceIdFor, mintDeviceKey, type AccountFile } from '../src/main/account-v2'
import { claimThroughSetup } from '../tests/support/second-step'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENTRY = path.join(ROOT, 'out', 'daemon', 'index.js')
const PASSWORD = 'correct horse battery staple'
const PAIRED_MS = 120_000

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const redact = (text: string): string => text.replaceAll(/[A-Za-z0-9_-]{28,}/g, '[value]')
const readJson = (file: string): any => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** The machine's own facts a program needs, and nothing of the person's. */
function systemEnv(slot: string): Record<string, string> {
  const home = path.join(slot, 'home')
  const tmp = path.join(slot, 'tmp')
  if (process.platform !== 'win32') return { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, TMPDIR: `${tmp}/`, LANG: 'en_US.UTF-8' }
  const root = process.env.SystemRoot ?? 'C:\\Windows'
  return {
    SystemRoot: root, windir: root, SystemDrive: root.slice(0, 2), ComSpec: `${root}\\System32\\cmd.exe`,
    PATHEXT: '.COM;.EXE;.BAT;.CMD', PATH: `${root}\\System32;${root};${root}\\System32\\WindowsPowerShell\\v1.0`,
    USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    TEMP: tmp, TMP: tmp, USERNAME: process.env.USERNAME ?? 'cookrew'
  }
}

async function main(): Promise<number> {
  if (!existsSync(ENTRY)) throw new Error('out/daemon/index.js is not there: npm run daemon:build first')
  const base = mkdtempSync(path.join(tmpdir(), 'crp-'))
  const state = path.join(base, 'registry')
  mkdirSync(state)
  const server = createRegistry({
    store: new RegistryStore(state), log: new TransparencyLog(state), identity: new IdentityService(state),
    doors: new DoorStore(state, { allowPrivate: true }), stars: new StarStore(state), v2: createV2(state, { secondStep: 'required' })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const post = async (route: string, body: unknown, token?: string): Promise<any> => {
    const headers = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }
    const text = await (await fetch(origin + route, { method: 'POST', headers, body: JSON.stringify(body) })).text()
    return text === '' ? {} : JSON.parse(text)
  }
  /** The password on a computer the account has never seen, and yes on the one it is signed in on. */
  const signIn = async (device: Record<string, unknown>, approver: string): Promise<any> => {
    const asked = await post('/v2/sessions', { username: 'owner', password: PASSWORD, device })
    if (typeof asked.pending !== 'string') throw new Error(`the sign-in answered ${String(asked.error)}`)
    const { approval } = await post(`/v2/sessions/${asked.pending}/approve`, {})
    await post(`/v2/me/approvals/${approval}`, { decision: 'approve', match: asked.match }, approver)
    return (await fetch(`${origin}/v2/sessions/${asked.pending}`)).json()
  }

  const logs = new Map<string, string>()
  const children: ChildProcess[] = []
  const machines = ['First computer', 'Second computer'].map((name, i) => {
    const keys = mintDeviceKey()
    return { name, keys, id: deviceIdFor(keys.publicKeyJwk), slot: path.join(base, String(i)), port: 18975 + i * 10 }
  })
  let first = ''
  try {
    for (const [i, m] of machines.entries()) {
      const device = { id: m.id, kind: 'desktop', name: m.name, jwk: m.keys.publicKeyJwk }
      const session = i === 0 ? await claimThroughSetup(origin, { username: 'owner', password: PASSWORD, device }) : await signIn(device, first)
      if (typeof session.token !== 'string') throw new Error(`${m.name}: no session (${String(session.error ?? session.status)})`)
      if (i === 0) first = session.token
      const home = path.join(m.slot, 'cookrew')
      const env = systemEnv(m.slot)
      for (const dir of [home, path.join(m.slot, 'userdata'), env.HOME, env.TMPDIR ?? env.TEMP, env.APPDATA, env.LOCALAPPDATA]) if (dir) mkdirSync(dir, { recursive: true })
      const account: AccountFile = {
        username: 'owner', deviceId: m.id, kind: 'desktop', name: m.name, privateKeyJwk: m.keys.privateKeyJwk, publicKeyJwk: m.keys.publicKeyJwk,
        registry: origin, session: { token: session.token, exp: session.exp }, unlock: null, lockAfterMs: 0,
        claimedAt: Date.now(), workspacesReachable: true, recoveryCodesSavedAt: null
      }
      writeFileSync(path.join(home, 'account.json'), JSON.stringify(account), { mode: 0o600 })
      const child = spawn(process.execPath, [ENTRY], {
        cwd: m.slot,
        env: {
          ...env, COOKREW_HOME: home, COOKREWD: '1', COOKREWD_PARENT_PIPE: '1', COOKREWD_USER_DATA: path.join(m.slot, 'userdata'), COOKREWD_APP_ROOT: ROOT,
          COOKREW_MULTIPLEXER: 'direct', COOKREW_REGISTRY: origin, COOKREW_SITE: origin, COOKREW_INTERACTIVE_BROWSER: '0', COOKREW_TELEMETRY: '0',
          COOKREW_TODO_BOARD: '', COOKREW_MOBILE_PORT: String(m.port), COOKREW_MOBILE_HTTPS_PORT: String(m.port + 4)
        },
        stdio: ['pipe', 'pipe', 'pipe']
      })
      children.push(child)
      for (const from of [child.stdout, child.stderr]) from?.on('data', (b) => logs.set(m.name, (logs.get(m.name) ?? '') + String(b)))
      child.on('exit', (code) => logs.set(m.name, `${logs.get(m.name) ?? ''}\n(exited ${code})\n`))
    }

    const started = Date.now()
    const at = machines.map(() => 0)
    while (Date.now() - started < PAIRED_MS && at.some((t) => t === 0)) {
      await wait(500)
      for (const [i, m] of machines.entries()) {
        const other = machines[1 - i]
        if (at[i] === 0 && readJson(path.join(m.slot, 'cookrew', 'machine-keys.json'))?.[other.id]?.token) at[i] = Date.now() - started
      }
    }
    let failed = false
    for (const [i, m] of machines.entries()) {
      const pins = readJson(path.join(m.slot, 'cookrew', 'seal-pins.json'))
      const met = pins?.seen?.[machines[1 - i].id] !== undefined
      const good = at[i] > 0 && met
      failed ||= !good
      console.log(`${good ? 'PASS' : 'FAIL'}  ${m.name} (${process.platform}): ${at[i] > 0 ? `holds the other's key after ${(at[i] / 1000).toFixed(1)} s` : 'no key for the other'}; ${met ? 'met it over the sealed relay' : 'never met it'}; ${existsSync(path.join(m.slot, 'cookrew', 'certs', 'cert.pem')) ? 'with' : 'without'} a certificate`)
    }
    if (failed) for (const [name, log] of logs) console.log(`--- ${name}\n${redact(log).split('\n').slice(-40).join('\n')}`)
    return failed ? 1 : 0
  } finally {
    for (const child of children) child.stdin?.end()
    await wait(3000)
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
    server.closeAllConnections()
    server.close()
    await wait(500)
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
}

process.exit(await main())
