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

/** Remove, Removing… while it is sent, then the order's Ending until a read of the list drops it. */
export function SandboxOrderAction({ order, busy, removing = false, onRemove }: {
  readonly order: SandboxOrder
  readonly busy?: boolean
  /** This order's own Remove is on its way. */
  readonly removing?: boolean
  readonly onRemove: (id: string) => void
}): React.JSX.Element {
  const ending = order.state === 'ending'
  return (
    <button type="button" className="cr-sandbox-remove" disabled={busy || removing || ending} aria-busy={removing || undefined} onClick={() => onRemove(order.id)}>
      {removing ? COPY.removing : ending ? ORDER_STATE_WORDS.ending : COPY.remove}
    </button>
  )
}

/**
 * The one line where the list is (owner 2026-11-30): a refusal first, then a
 * slow end, then what a Remove did. Plain text, no modal.
 */
export function SandboxPanelLine({ problem, slow, notice }: {
  readonly problem: string | null
  readonly slow: string | null
  readonly notice: string | null
}): React.JSX.Element | null {
  if (problem) return <p className="zv-sandbox-problem" role="alert">{problem}</p>
  const said = slow ?? notice
  return said ? <p className="zv-sandbox-problem zv-sandbox-notice" role="status">{said}</p> : null
}

export function PendingSandboxTile({ order, busy, removing, onRemove, onDismiss }: {
  readonly order: SandboxOrder
  readonly busy?: boolean
  readonly removing?: boolean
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
        <SandboxOrderAction order={order} busy={busy} removing={removing} onRemove={onRemove} />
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
