import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { json, readJsonBody } from './http'
import { signedIn, type V2Identity } from './v2-http'
import { Limiter } from './v2-limiter'
import { isHosted } from './hosted-scope'

/**
 * THE OWNER'S SIGN-INS, BETWEEN THEIR MACS (owner 12-08, after Kumomado:
 * 「实现cookie的加密传递」). The registry's half of src/main/signin-jar.ts.
 *
 * It keeps, per account, ONE envelope it cannot open: the jar sealed with a
 * content key, and that key wrapped to each of the account's Macs. It also
 * keeps each Mac's public key, so a Mac that has the content key can wrap it
 * for a Mac that joined later. It never holds a key that opens anything.
 *
 *   GET  /v2/me/signin-jar                      {version, envelope|null, macs: {deviceId: publicKey}}
 *   PUT  /v2/me/signin-jar/mac                  {publicKey}   this Mac's key (the session's own device only)
 *   PUT  /v2/me/signin-jar                      {base, envelope} → {version}; 409 {version} when base is stale
 *   DELETE /v2/me/signin-jar                    the account's jar and keys, gone
 *
 * A desktop's own session only: no console, no hosted sandbox, no pending
 * phone. The trust it asks for, said plainly: a Mac that holds the content key
 * wraps it for every key listed here, so the registry could list a key of its
 * own; the account's Mac list is the same trust the rest of the account rests on.
 */

const MAX_ENVELOPE_BYTES = 6 * 1024 * 1024
const MAX_MACS = 32
const PUBLIC_KEY = /^[A-Za-z0-9_-]{40,64}$/
const WRAP = /^[A-Za-z0-9_-]{40,64}\.[A-Za-z0-9_.-]{40,400}$/
const BOX = /^[A-Za-z0-9_-]+$/
const headers = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' }

interface JarRecord {
  version: number
  updatedAt: number
  envelope: { v: 1; box: string; keys: Record<string, string> } | null
  macs: Record<string, { publicKey: string; addedAt: number }>
}

const emptyRecord = (): JarRecord => ({ version: 0, updatedAt: 0, envelope: null, macs: {} })

/** An envelope the registry may keep: its shape only; what is inside stays sealed. */
export function readEnvelope(raw: unknown, macs: Record<string, unknown>): JarRecord['envelope'] | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  if (e.v !== 1 || typeof e.box !== 'string' || !BOX.test(e.box) || !e.keys || typeof e.keys !== 'object') return null
  const keys: Record<string, string> = {}
  for (const [deviceId, wrapped] of Object.entries(e.keys as Record<string, unknown>)) {
    if (typeof wrapped !== 'string' || !WRAP.test(wrapped) || !Object.hasOwn(macs, deviceId)) return null
    keys[deviceId] = wrapped
  }
  if (Object.keys(keys).length === 0) return null
  return { v: 1, box: e.box, keys }
}

export function createSigninJars(v2: V2Identity, directory: string, now: () => number = Date.now) {
  const limit = new Limiter(60)
  const dirOf = (account: { username: string; claimedAt: number }): string =>
    path.join(directory, createHash('sha256').update(`${account.username}\0${account.claimedAt}`).digest('hex'))
  const load = (dir: string): JarRecord => {
    const file = path.join(dir, 'jar.json')
    if (!existsSync(file)) return emptyRecord()
    try { return { ...emptyRecord(), ...(JSON.parse(readFileSync(file, 'utf8')) as JarRecord) } } catch { return emptyRecord() }
  }
  const store = (dir: string, record: JarRecord): void => {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = path.join(dir, 'jar.json')
    writeFileSync(`${file}.tmp`, JSON.stringify(record), { mode: 0o600 })
    renameSync(`${file}.tmp`, file)
  }
  const send = (response: ServerResponse, status: number, body: unknown): void => json(response, status, body, headers)

  async function handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const signed = signedIn(request, v2, 'bearer')
    if (!signed || isHosted(signed.device) || signed.claims.via === 'console') return send(response, 401, { error: 'unauthenticated' })
    if (!limit.take(signed.account.username)) return send(response, 429, { error: 'rate_limited' })
    const dir = dirOf(signed.account)
    const record = load(dir)
    const method = request.method ?? 'GET'
    const macs = (): Record<string, string> => Object.fromEntries(Object.entries(record.macs).map(([id, m]) => [id, m.publicKey]))

    if (url.pathname === '/v2/me/signin-jar/mac' && method === 'PUT') {
      const body = await readJsonBody(request, 2048)
      const publicKey = body.ok ? body.value.publicKey : null
      if (typeof publicKey !== 'string' || !PUBLIC_KEY.test(publicKey)) return send(response, 400, { error: 'bad_key' })
      const deviceId = signed.device.id
      if (!record.macs[deviceId] && Object.keys(record.macs).length >= MAX_MACS) return send(response, 409, { error: 'mac_limit' })
      // A Mac's new key makes the content key wrapped to its old one useless: that wrap goes.
      const changed = record.macs[deviceId]?.publicKey !== publicKey
      record.macs[deviceId] = { publicKey, addedAt: record.macs[deviceId]?.addedAt ?? now() }
      if (changed && record.envelope?.keys[deviceId]) {
        const { [deviceId]: _old, ...keys } = record.envelope.keys
        record.envelope = Object.keys(keys).length ? { ...record.envelope, keys } : null
      }
      store(dir, record)
      return send(response, 200, { version: record.version, macs: macs() })
    }
    if (url.pathname !== '/v2/me/signin-jar') return send(response, 404, { error: 'not_found' })
    if (method === 'GET') return send(response, 200, { version: record.version, envelope: record.envelope, macs: macs() })
    if (method === 'DELETE') {
      rmSync(dir, { recursive: true, force: true })
      return send(response, 200, { ok: true })
    }
    if (method !== 'PUT') return send(response, 405, { error: 'method_not_allowed' })
    const body = await readJsonBody(request, MAX_ENVELOPE_BYTES)
    if (!body.ok) return send(response, body.reason === 'too_large' ? 413 : 400, { error: body.reason })
    if (body.value.base !== record.version) return send(response, 409, { error: 'stale', version: record.version })
    const envelope = readEnvelope(body.value.envelope, record.macs)
    if (!envelope) return send(response, 400, { error: 'bad_envelope' })
    // Only a Mac whose key is listed writes: it must be able to read what it overwrote.
    if (!record.macs[signed.device.id]) return send(response, 403, { error: 'mac_unknown' })
    record.envelope = envelope
    record.version += 1
    record.updatedAt = now()
    store(dir, record)
    return send(response, 200, { version: record.version })
  }

  return {
    /** The jar routes; false when the address is not one of them. */
    handleApi(request: IncomingMessage, response: ServerResponse, url: URL): boolean {
      if (url.pathname !== '/v2/me/signin-jar' && url.pathname !== '/v2/me/signin-jar/mac') return false
      void handle(request, response, url).catch(() => { if (!response.headersSent) send(response, 500, { error: 'signin_jar_unavailable' }) })
      return true
    },
    /** An account is deleted: its jar goes with it. */
    forget(account: { username: string; claimedAt: number }): void {
      rmSync(dirOf(account), { recursive: true, force: true })
    }
  }
}
