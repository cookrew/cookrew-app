import { parseSandboxOrder, shownSentence, type ProviderOffer, type SandboxOrder } from '../../shared/cloud'
import { SANDBOX_ORDER_WORDS as WORDS } from '../../shared/cloud-words'
import { SANDBOX_NAME_MAX } from '../../shared/sandbox'
import type { CloudAnswer } from './models'
import { refusalOf, saidNo, unreachedWords, type RegistryCall } from './registry-call'

/**
 * CLOUD SANDBOXES FOR ANY USER (shared/cloud.ts · SANDBOXES), over the
 * registry's user routes: which providers offer sandboxes, an order, this
 * user's orders, an end. Capacity and the one-at-a-time rule are the
 * registry's; this only asks, and says its refusals in this app's words.
 */

export interface CloudSandboxes {
  providers(): Promise<CloudAnswer<ProviderOffer[]>>
  order(input: unknown): Promise<CloudAnswer<SandboxOrder>>
  orders(): Promise<CloudAnswer<SandboxOrder[]>>
  /** The order as ending; null for one that had already ended. */
  end(id: unknown): Promise<CloudAnswer<SandboxOrder | null>>
}

/** The contract's limit on a first task (shared/cloud.ts · parseSandboxOrder keeps up to 2000). */
export const FIRST_TASK_MAX = 2000
const ID = /^[A-Za-z0-9_-]{1,64}$/

const isRow = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const word = (v: unknown, max = 64): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null)

/** An offer as GET /v2/providers lists it; null when it cannot be read. Its name is another party's words. */
export function parseProviderOffer(raw: unknown): ProviderOffer | null {
  if (!isRow(raw)) return null
  const account = word(raw.account)
  const deviceId = word(raw.deviceId)
  const name = shownSentence(raw.name)?.slice(0, 80) ?? null
  if (account === null || deviceId === null || name === null) return null
  const s = isRow(raw.sandboxes) ? raw.sandboxes : null
  const sandboxes = s && count(s.capacity) && count(s.free) && count(s.lifetimeMs) ? { capacity: s.capacity, free: s.free, lifetimeMs: s.lifetimeMs } : null
  const m = isRow(raw.models) ? raw.models : null
  const models = m && typeof m.origin === 'string' && Array.isArray(m.models) && m.models.every((one) => word(one, 128) !== null) ? { origin: m.origin, models: m.models as string[] } : null
  return { account, deviceId, name, official: raw.official === true, online: raw.online === true, sandboxes, models }
}

const text = (v: unknown, max: number): string | null | undefined => {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') return null
  const trimmed = v.trim()
  return trimmed === '' ? undefined : trimmed.slice(0, max)
}

function orderBody(input: unknown): { provider: string; name?: string; firstTask?: string } | null {
  if (!isRow(input) || typeof input.provider !== 'string' || !ID.test(input.provider)) return null
  const name = text(input.name, SANDBOX_NAME_MAX)
  const firstTask = text(input.firstTask, FIRST_TASK_MAX)
  if (name === null || firstTask === null) return null
  return { provider: input.provider, ...(name ? { name } : {}), ...(firstTask ? { firstTask } : {}) }
}

function orderRefusal(status: number, body: unknown): string {
  const { code } = refusalOf(body)
  if (code === 'limit' || status === 409) return WORDS.limit
  if (code === 'full' || status === 503) return WORDS.full
  if (code === 'not_found' || status === 404) return WORDS.gone
  if (code === 'sandbox_device') return WORDS.sandboxDevice
  return saidNo(status, body)
}

export function createCloudSandboxes(deps: { readonly registry: RegistryCall }): CloudSandboxes {
  const providers = async (): Promise<CloudAnswer<ProviderOffer[]>> => {
    const sent = await deps.registry('/v2/providers')
    if (!sent.ok) return { ok: false, why: unreachedWords(sent.reason) }
    if (sent.status !== 200) return { ok: false, why: saidNo(sent.status, sent.body) }
    const list = isRow(sent.body) && Array.isArray(sent.body.providers) ? sent.body.providers : null
    if (list === null) return { ok: false, why: WORDS.unreadable }
    return { ok: true, value: list.flatMap((one) => parseProviderOffer(one) ?? []) }
  }

  const order = async (input: unknown): Promise<CloudAnswer<SandboxOrder>> => {
    const body = orderBody(input)
    if (body === null) return { ok: false, why: WORDS.badOrder }
    const sent = await deps.registry('/v2/me/cloud-sandboxes', { method: 'POST', body })
    if (!sent.ok) return { ok: false, why: unreachedWords(sent.reason) }
    if (sent.status !== 201) return { ok: false, why: orderRefusal(sent.status, sent.body) }
    const made = parseSandboxOrder(sent.body)
    return made === null ? { ok: false, why: WORDS.unreadable } : { ok: true, value: made }
  }

  const orders = async (): Promise<CloudAnswer<SandboxOrder[]>> => {
    const sent = await deps.registry('/v2/me/cloud-sandboxes')
    if (!sent.ok) return { ok: false, why: unreachedWords(sent.reason) }
    if (sent.status !== 200) return { ok: false, why: saidNo(sent.status, sent.body) }
    const list = isRow(sent.body) && Array.isArray(sent.body.orders) ? sent.body.orders : null
    if (list === null) return { ok: false, why: WORDS.unreadable }
    return { ok: true, value: list.flatMap((one) => parseSandboxOrder(one) ?? []) }
  }

  const end = async (id: unknown): Promise<CloudAnswer<SandboxOrder | null>> => {
    if (typeof id !== 'string' || !ID.test(id)) return { ok: false, why: WORDS.notOrder }
    const sent = await deps.registry(`/v2/me/cloud-sandboxes/${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (!sent.ok) return { ok: false, why: unreachedWords(sent.reason) }
    if (sent.status === 204) return { ok: true, value: null }
    if (sent.status !== 202 && sent.status !== 200) return { ok: false, why: sent.status === 404 ? WORDS.notOrder : saidNo(sent.status, sent.body) }
    const ending = parseSandboxOrder(sent.body)
    return ending === null ? { ok: false, why: WORDS.unreadable } : { ok: true, value: ending }
  }

  return { providers, order, orders, end }
}
