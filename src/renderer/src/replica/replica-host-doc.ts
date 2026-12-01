/**
 * THE DOCUMENT A PAGE REPLICA IS DRAWN IN (design: docs/browser-native-view-design-2026-11-30.html, section 3).
 *
 * A replica is a copy of another site's DOM: its markup, its styles, its text,
 * recorded in the card's Chrome on the Mac. On the phone that copy is drawn by
 * the phone's own browser, which is exactly the place it must not be able to
 * act. Two walls keep it inert, and they are the security boundary of the
 * replica on this side:
 *
 *   SCRIPTS ARE OFF. The host frame is `sandbox="allow-same-origin"` and
 *   nothing more: no allow-scripts, so no <script> in the copy, no inline
 *   on* handler and no javascript: URL can run, whatever the recorder let
 *   through. The site's own code already runs once, on the Mac, against the
 *   real page; running it again here would be a second page with the console's
 *   origin in reach. allow-same-origin is what lets the console's own code
 *   (rrweb's Replayer, replica-surface.ts) build the copy with DOM calls from
 *   outside; it grants the copy nothing, because the copy has no script to use
 *   it with. Nested frames inherit the same flags (rrweb draws into a frame of
 *   its own inside this one, also same-origin only).
 *
 *   THE NETWORK IS OFF. The host is a blob: document whose only content is a
 *   Content-Security-Policy meta: nothing by default, and pictures, styles,
 *   fonts and media only from blob: or data:. A copied <img src="https://…">,
 *   a stylesheet link or a CSS url() pointing at the site is refused, so the
 *   phone never speaks to the site (its cookies, its IP, its risk checks stay
 *   with the Mac's Chrome) and never leaks that it is looking. Frames rrweb
 *   makes inside inherit this policy (about:blank takes its creator's).
 *
 * The host carries nothing else: no script, no style, no markup. The parent
 * adds one style element with DOM calls once it has loaded (HOST_STYLE), and
 * rrweb builds the copy under its body.
 */

export const REPLICA_HOST_CSP =
  "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline' blob:; font-src blob: data:; media-src blob:"

/** Same-origin only: the parent may build in it; nothing in it may run. */
export const REPLICA_SANDBOX = 'allow-same-origin'

/**
 * The host's one style, added by the parent: no cursor, no border, nothing that loads.
 *
 * THE HOST DOES NOT SCROLL; THE COPY DOES. rrweb's live Replayer draws the copy
 * in a frame of its own, which replica-surface.ts pins to the page's viewport
 * (hello.vw x hello.vh, 1:1 CSS pixels) and enableInteract makes take the finger
 * (scrolling="auto", pointer-events). The copy's own document is as tall as the
 * page and scrolls inside that frame, natively, and its scrollTop is what goes
 * back as rscroll. The host is exactly that one frame's size, so it has nothing
 * to scroll; making it scroll would only add a second scroller around the first.
 * Proved with a real touch drag: replica-render.integration.test.ts.
 */
export const HOST_STYLE =
  'html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#fff}' +
  '.replayer-wrapper{position:relative;width:100%;height:100%}' +
  '.replayer-mouse,.replayer-mouse-tail{display:none!important}' +
  'iframe{border:0;display:block}'

/** The whole host document: its policy and nothing else. */
export const replicaHostHtml = (): string => `<!doctype html><meta http-equiv="Content-Security-Policy" content="${REPLICA_HOST_CSP}">`

export interface ReplicaHostUrls {
  createObjectURL(blob: Blob): string
  revokeObjectURL(url: string): void
}

export interface ReplicaHost {
  /** The sandboxed frame, already on the page. */
  readonly frame: HTMLIFrameElement
  /** The host document once it has loaded and carries the policy; the parent builds in it. */
  readonly ready: Promise<Document>
  dispose(): void
}

const carriesPolicy = (doc: Document | null): doc is Document =>
  doc?.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') === REPLICA_HOST_CSP

/**
 * A host frame in `container`: sandboxed before it has a document or a place
 * on the page, then given the blob. Ready on the first load whose document is
 * the host (any other load, such as an initial about:blank, is not).
 */
export function createReplicaHost(container: HTMLElement, urls: ReplicaHostUrls = URL): ReplicaHost {
  const url = urls.createObjectURL(new Blob([replicaHostHtml()], { type: 'text/html;charset=utf-8' }))
  let revoked = false
  const revoke = (): void => {
    if (revoked) return
    revoked = true
    urls.revokeObjectURL(url)
  }
  const frame = container.ownerDocument.createElement('iframe')
  frame.setAttribute('sandbox', REPLICA_SANDBOX)
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.setAttribute('title', 'page replica')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.border = '0'
  frame.style.display = 'block'
  frame.style.width = '100%'
  frame.style.height = '100%'
  frame.style.background = '#fff'

  let onLoad: (() => void) | null = null
  const ready = new Promise<Document>((resolve) => {
    onLoad = (): void => {
      const doc = frame.contentDocument
      if (!carriesPolicy(doc)) return
      if (onLoad) frame.removeEventListener('load', onLoad)
      revoke()
      const style = doc.createElement('style')
      style.textContent = HOST_STYLE
      doc.head.appendChild(style)
      resolve(doc)
    }
    frame.addEventListener('load', onLoad)
  })
  frame.src = url
  container.appendChild(frame)

  return {
    frame,
    ready,
    dispose: () => {
      if (onLoad) frame.removeEventListener('load', onLoad)
      frame.remove()
      revoke()
    }
  }
}
