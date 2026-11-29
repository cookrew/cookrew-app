import { useEffect, useSyncExternalStore } from 'react'
import { shownSentence, type ProviderOffer, type SandboxOrder } from '../../../shared/cloud'
import { SANDBOX_ORDER_WORDS as COPY } from '../../../shared/cloud-words'
import { useDesktopDeviceCreation } from '../new-thing/DesktopDeviceCreation'
import { SandboxOrderDetails } from '../new-thing/DeviceTiles'
import type { SandboxPanel } from '../new-thing/sandbox-panel'
import { liveOrders, offeredProviders, removable } from './cloud-sandboxes-view'
import './devices-guide.css'

export interface CloudSandboxesViewProps {
  readonly providers: readonly ProviderOffer[]
  readonly orders: readonly SandboxOrder[]
  readonly problem: string | null
  /** 'order:<deviceId>' or 'end:<orderId>' while that runs. */
  readonly busy: string | null
  onNew?: () => void
  onEnd(id: string): void
}

function OrderRow({ order, busy, onEnd }: { order: SandboxOrder; busy: string | null; onEnd: (id: string) => void }): React.JSX.Element {
  return (
    <div className="cr-devices-use" data-order={order.id} data-state={order.state}>
      <span className="cr-sandbox-words"><SandboxOrderDetails order={order} /></span>
      {removable(order) && (
        <button type="button" className="cr-routing-btn" disabled={busy !== null || order.state === 'ending'} onClick={() => onEnd(order.id)}>
          {busy === `end:${order.id}` ? COPY.removing : COPY.remove}
        </button>
      )}
    </div>
  )
}

export function CloudSandboxesView({ providers, orders, problem, busy, onNew, onEnd }: CloudSandboxesViewProps): React.JSX.Element {
  const offers = offeredProviders(providers)
  const shown = liveOrders(orders)
  return (
    <section className="cr-devices cr-sandboxes cr-cloud-sandboxes" aria-label={COPY.head}>
      <div className="cr-routing-seg">{COPY.head}</div>
      <p className="small">{COPY.lede}</p>
      {offers.length === 0 ? <small>{COPY.noProviders}</small> : offers.map((offer) => {
        const name = shownSentence(offer.name) ?? 'Cookrew Cloud'
        return (
          <div className="cr-devices-step" key={offer.deviceId}>
            <b>{name}</b>
            <small>{offer.online && offer.sandboxes ? COPY.free(offer.sandboxes.free, offer.sandboxes.capacity) : COPY.offline}</small>
            <small>{COPY.reads(name)}</small>
          </div>
        )
      })}
      {onNew && <button type="button" className="cr-routing-btn primary" onClick={onNew}>New cloud sandbox</button>}
      {shown.length === 0 ? <small>{COPY.none}</small> : shown.map((order) => <OrderRow key={order.id} order={order} busy={busy} onEnd={onEnd} />)}
      {problem && (
        <small className="cr-routing-bad" role="alert">
          {shownSentence(problem)}
        </small>
      )}
    </section>
  )
}

function CloudSandboxesListing({ panel, onNew }: { readonly panel: SandboxPanel; readonly onNew: () => void }): React.JSX.Element {
  const state = useSyncExternalStore(panel.subscribe, panel.get, panel.get)
  useEffect(() => {
    void panel.loadProviders()
    return panel.watch()
  }, [panel])
  return <CloudSandboxesView providers={state.providers} orders={state.orders} problem={state.problem ?? state.offersProblem} busy={state.busy} onNew={onNew} onEnd={(id) => void panel.end(id)} />
}

export function CloudSandboxesSection(): React.JSX.Element | null {
  const creation = useDesktopDeviceCreation()
  return creation && <CloudSandboxesListing panel={creation.panel} onNew={creation.open} />
}
