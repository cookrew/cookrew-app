import { cookrew } from '../api'
import { CrIcon } from '../icons'
import { externalOpenMode } from '../../../shared/external-url'

/**
 * "Open in browser": hand the page to a REAL browser. Two environments, two
 * mechanisms, one deliberate difference:
 *
 * - DESKTOP, the Electron renderer (bridge has openExternal): the system's
 *   default browser through shell.openExternal — an <a> inside the app shell
 *   would navigate the canvas away.
 * - CONSOLE, a browser tab on a phone or a computer (no bridge method): a
 *   genuine anchor to a new tab. On the phone this IS the deep-link handoff —
 *   iOS Universal Links and Android App Links fire on a real user-gesture https
 *   navigation, and routing the click through JS instead loses the app-open on
 *   iOS. (A machine's page shown inside the desktop app as a guest is a console
 *   page too: its new tab is turned into the system browser by the guest's own
 *   window-open handler, machine-guest-install.ts.)
 *
 * Mode selection (incl. why non-web URLs disable rather than hide on the
 * button path) lives in externalOpenMode, where it is unit-tested.
 *
 * The press stays on the control (onPointerDown): it sits OVER a live page
 * (MobileBrowserFrame), whose own pointerdown captures the pointer to drive
 * the page — let through, the click went to the page under the button and
 * nothing opened.
 */
export function OpenExternal({ url, className }: { url: string; className?: string }): React.JSX.Element | null {
  return <OpenExternalControl url={url} className={className} open={cookrew().openExternal} />
}

const stay = (event: { stopPropagation(): void }): void => event.stopPropagation()

/** The control itself, given the desktop's opener (undefined on the console). */
export function OpenExternalControl({
  url,
  className,
  open
}: {
  url: string
  className?: string
  open: ((url: string) => Promise<void>) | undefined
}): React.JSX.Element | null {
  const mode = externalOpenMode(open !== undefined, url)
  if (mode === 'hidden') return null
  const cls = `${className ?? ''} nodrag`.trim()
  if (mode === 'anchor') {
    return (
      <a
        className={cls}
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        draggable={false}
        title="Open in a new tab"
        aria-label="Open in a new tab"
        onPointerDown={stay}
        onClick={stay}
      >
        <CrIcon name="external" />
      </a>
    )
  }
  return (
    <button
      type="button"
      className={cls}
      disabled={mode === 'disabled'}
      title="Open in your browser"
      aria-label="Open in your browser"
      onPointerDown={stay}
      onClick={(e) => {
        e.stopPropagation()
        // Failure (OS refused, handler rejected) is not actionable here; a
        // rejection crossing IPC unhandled would only spam the console relay.
        void open?.(url).catch(() => undefined)
      }}
    >
      <CrIcon name="external" />
    </button>
  )
}
