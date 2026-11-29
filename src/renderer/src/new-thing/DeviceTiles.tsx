import { shownSentence, type SandboxOrder } from '../../../shared/cloud'
import { ORDER_STATE_WORDS, SANDBOX_ORDER_WORDS as COPY } from '../../../shared/cloud-words'
import { CrIcon } from '../icons'
import './device-tiles.css'

export function SandboxOrderDetails({ order }: { readonly order: SandboxOrder }): React.JSX.Element {
  const error = shownSentence(order.error)
  return (
    <>
      <strong>{shownSentence(order.name) ?? 'Cloud sandbox'}</strong>
      <span role="status">{ORDER_STATE_WORDS[order.state]}</span>
      {error && <q>{error}</q>}
    </>
  )
}

export function SandboxOrderAction({ order, busy, onRemove }: {
  readonly order: SandboxOrder
  readonly busy?: boolean
  readonly onRemove: (id: string) => void
}): React.JSX.Element {
  return (
    <button type="button" className="cr-sandbox-remove" disabled={busy || order.state === 'ending'} onClick={() => onRemove(order.id)}>
      {order.state === 'ending' ? ORDER_STATE_WORDS.ending : COPY.remove}
    </button>
  )
}

export function PendingSandboxTile({ order, busy, onRemove, onDismiss }: {
  readonly order: SandboxOrder
  readonly busy?: boolean
  readonly onRemove: (id: string) => void
  readonly onDismiss: (id: string) => void
}): React.JSX.Element {
  const failed = order.state === 'failed'
  return (
    <article className="cr-device-tile cr-device-tile-order" data-order-state={order.state}>
      <CrIcon name="remote-desktop" />
      <SandboxOrderDetails order={order} />
      {failed ? (
        <button type="button" onClick={() => onDismiss(order.id)}>Dismiss</button>
      ) : (
        <SandboxOrderAction order={order} busy={busy} onRemove={onRemove} />
      )}
    </article>
  )
}

export function NewDeviceTile({ onClick }: { readonly onClick: () => void }): React.JSX.Element {
  return (
    <button type="button" className="cr-device-tile cr-device-tile-add" onClick={onClick}>
      <span aria-hidden="true">＋</span> New device
    </button>
  )
}
