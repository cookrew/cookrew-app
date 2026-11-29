import { useCallback, useEffect, useRef, useState } from 'react'
import { cookrew, type CookrewApi } from '../api'
import type { ProviderOffer, SandboxOrder } from '../../../shared/cloud'
import { ORDER_STATE_WORDS, SANDBOX_ORDER_WORDS as COPY, type CloudAnswer } from '../../../shared/cloud-words'
import { liveOrders, offeredProviders, removable } from './cloud-sandboxes-view'
import './devices-guide.css'

/**
 * CLOUD SANDBOXES, UNDER YOUR COMPUTERS (main/cloud/sandboxes.ts): the official
 * providers' offers, New sandbox with an optional first task, and this user's
 * orders with how far each got and a Remove. A provider's name and an order's
 * error are another party's words: drawn as text, the error quoted as its own.
 */

/** An order walks its states in about a minute; offers change seldom. */
const ORDERS_EVERY_MS = 5_000
const OFFERS_EVERY_MS = 60_000
const FIRST_TASK_MAX = 2000

type SandboxesApi = Pick<CookrewApi, 'cloudSandboxProviders' | 'cloudSandboxOrder' | 'cloudSandboxOrders' | 'cloudSandboxEnd'>

export interface CloudSandboxesViewProps {
  readonly providers: readonly ProviderOffer[]
  readonly orders: readonly SandboxOrder[]
  readonly problem: string | null
  /** 'order:<deviceId>' or 'end:<orderId>' while that runs. */
  readonly busy: string | null
  onOrder(provider: string, firstTask: string): void
  onEnd(id: string): void
}

function OfferRow({ offer, busy, onOrder }: { offer: ProviderOffer; busy: string | null; onOrder: (provider: string, firstTask: string) => void }): React.JSX.Element {
  const [task, setTask] = useState('')
  const room = offer.sandboxes
  return (
    <div className="cr-devices-step cr-sandbox-host" data-provider={offer.deviceId}>
      <b>{offer.name}</b>
      <small>{offer.online && room ? COPY.free(room.free, room.capacity) : COPY.offline}</small>
      <small>{COPY.reads(offer.name)}</small>
      <div className="cr-devices-use">
        <input className="cr-sandbox-task" type="text" value={task} maxLength={FIRST_TASK_MAX} placeholder={COPY.task} aria-label={COPY.task} onChange={(e) => setTask(e.target.value)} />
        <button type="button" className="cr-routing-btn primary" disabled={busy !== null || !offer.online} onClick={() => onOrder(offer.deviceId, task)}>
          {busy === `order:${offer.deviceId}` ? COPY.creating : COPY.create}
        </button>
      </div>
    </div>
  )
}

function OrderRow({ order, busy, onEnd }: { order: SandboxOrder; busy: string | null; onEnd: (id: string) => void }): React.JSX.Element {
  return (
    <div className="cr-devices-use" data-order={order.id} data-state={order.state}>
      <span>
        <b>{order.name}</b> <small>{ORDER_STATE_WORDS[order.state]}</small>
      </span>
      {removable(order) && (
        <button type="button" className="cr-routing-btn" disabled={busy !== null} onClick={() => onEnd(order.id)}>
          {busy === `end:${order.id}` ? COPY.removing : COPY.remove}
        </button>
      )}
      {order.error && (
        <small className="cr-routing-bad">
          {COPY.says} <q className="cr-sandbox-words">{order.error}</q>
        </small>
      )}
    </div>
  )
}

export function CloudSandboxesView({ providers, orders, problem, busy, onOrder, onEnd }: CloudSandboxesViewProps): React.JSX.Element {
  const offers = offeredProviders(providers)
  const shown = liveOrders(orders)
  return (
    <section className="cr-devices cr-sandboxes cr-cloud-sandboxes" aria-label={COPY.head}>
      <div className="cr-routing-seg">{COPY.head}</div>
      <p className="small">{COPY.lede}</p>
      {offers.length === 0 ? <small>{COPY.noProviders}</small> : offers.map((offer) => <OfferRow key={offer.deviceId} offer={offer} busy={busy} onOrder={onOrder} />)}
      {shown.length === 0 ? <small>{COPY.none}</small> : shown.map((order) => <OrderRow key={order.id} order={order} busy={busy} onEnd={onEnd} />)}
      {problem && (
        <small className="cr-routing-bad" role="alert">
          {problem}
        </small>
      )}
    </section>
  )
}

const valueOf = <T,>(answer: CloudAnswer<T> | { ok: false; reason: string } | undefined): T | null => (answer !== undefined && answer.ok ? answer.value : null)
const whyOf = (answer: { ok: boolean; why?: unknown } | undefined): string | null =>
  answer === undefined ? 'That did not work. Try again.' : answer.ok ? null : typeof answer.why === 'string' ? answer.why : 'This window cannot order sandboxes.'

/** Absent where the bridge has no Cookrew Cloud sandboxes (the phone, an older desktop, a server render). */
export function CloudSandboxesSection(): React.JSX.Element | null {
  const [api, setApi] = useState<SandboxesApi | null>(null)
  const [providers, setProviders] = useState<ProviderOffer[]>([])
  const [orders, setOrders] = useState<SandboxOrder[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const offersAt = useRef(Number.NEGATIVE_INFINITY)
  useEffect(() => {
    const bridge = cookrew()
    if (typeof bridge.cloudSandboxOrders === 'function') setApi(bridge)
  }, [])
  const read = useCallback(async (from: SandboxesApi, offersToo: boolean): Promise<void> => {
    if (offersToo) {
      offersAt.current = Date.now()
      const offered = valueOf(await from.cloudSandboxProviders?.().catch(() => undefined))
      if (offered !== null) setProviders(offered)
    }
    const listed = valueOf(await from.cloudSandboxOrders?.().catch(() => undefined))
    if (listed !== null) setOrders(listed)
  }, [])
  useEffect(() => {
    if (api === null) return undefined
    void read(api, true)
    const timer = setInterval(() => void read(api, Date.now() - offersAt.current >= OFFERS_EVERY_MS), ORDERS_EVERY_MS)
    return () => clearInterval(timer)
  }, [api, read])
  if (api === null) return null
  const act = async (key: string, work: () => Promise<{ ok: boolean; why?: unknown } | undefined>): Promise<void> => {
    setBusy(key)
    setProblem(null)
    const answer = await work().catch(() => undefined)
    setBusy(null)
    setProblem(whyOf(answer))
    await read(api, true)
  }
  const onOrder = (provider: string, firstTask: string): void =>
    void act(`order:${provider}`, () => api.cloudSandboxOrder?.({ provider, ...(firstTask.trim() ? { firstTask: firstTask.trim() } : {}) }) ?? Promise.resolve(undefined))
  const onEnd = (id: string): void => void act(`end:${id}`, () => api.cloudSandboxEnd?.(id) ?? Promise.resolve(undefined))
  return <CloudSandboxesView providers={providers} orders={orders} problem={problem} busy={busy} onOrder={onOrder} onEnd={onEnd} />
}
