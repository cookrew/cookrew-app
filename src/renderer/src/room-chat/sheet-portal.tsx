import { createPortal } from 'react-dom'

/**
 * A ROOM SHEET OVER THE WHOLE WINDOW. It is `position: fixed`, and a fixed box
 * inside a transformed ancestor (a machine's frame on the devices stop, the
 * deck's card) is placed against that ancestor instead: so it is drawn under
 * <body>. Where there is no document (a static render) it is drawn in place.
 */
export function SheetPortal({ children }: { children: React.ReactNode }): React.JSX.Element {
  return typeof document === 'undefined' ? <>{children}</> : createPortal(children, document.body)
}
