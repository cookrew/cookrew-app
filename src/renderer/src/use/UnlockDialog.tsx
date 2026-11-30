import { useCallback, useRef, type ReactNode } from 'react'

/**
 * Unlock and setup can open over the source picker or a card, so they stand in
 * the browser's top layer. While `busy`, Escape does nothing; a second Escape,
 * which the browser does not let a page refuse, reopens the dialog rather than
 * leaving the sheet mounted in a closed dialog that can never be shown again.
 */
export function UnlockDialog({ label, busy = false, onCancel, children }: {
  label: string
  busy?: boolean
  onCancel: () => void
  children: ReactNode
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement | null>(null)
  const held = useRef({ busy, onCancel })
  held.current = { busy, onCancel }
  const mount = useCallback((node: HTMLDialogElement | null): void => {
    if (node) node.showModal()
    else dialog.current?.close()
    dialog.current = node
  }, [])

  return (
    <dialog
      ref={mount}
      className="rp-unlock-dialog"
      role="dialog"
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault()
        if (!held.current.busy) held.current.onCancel()
      }}
      onClose={(event) => {
        // Unmounting closes it too; by the time that event runs the node is gone.
        const node = event.currentTarget
        if (!node.isConnected) return
        if (held.current.busy) node.showModal()
        else held.current.onCancel()
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="rp-confirm">{children}</div>
    </dialog>
  )
}
