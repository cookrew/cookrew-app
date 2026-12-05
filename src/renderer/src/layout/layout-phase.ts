/**
 * WHAT A LAYOUT RUN IS DOING, as the face and the badge say it.
 */
export type LayoutReason =
  /** The Mac said this page cannot be copied faithfully (a payment field, a frame's document, an overflow). */
  | 'page'
  /** The list is bigger than the wire carries. */
  | 'overflow'
  /** The order kept breaking, or drawing threw. */
  | 'broken'
  /** No WebGL 2, no canvas text tools, or the line never said anything in time. */
  | 'timeout'
  /** The line closed under the card. */
  | 'closed'
  /** The socket was refused (the Mac's switch off, the card not running, the viewer refused). */
  | 'refused'
  /** The relay line is not sealed: a layout list is the page's text. */
  | 'unsealed'
  /** The layout run could not draw this card and the picture is back. */
  | 'unsteady'

export type LayoutPhase =
  /** Waiting for the first list; the picture (or a placeholder) is on screen. */
  | { readonly kind: 'loading' }
  /** The list is drawn. */
  | { readonly kind: 'native'; readonly gen: number; readonly vw: number; readonly vh: number; readonly title: string }
  /** Back to the picture, and why. */
  | { readonly kind: 'picture'; readonly reason: LayoutReason }
