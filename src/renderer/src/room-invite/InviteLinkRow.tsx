import { useEffect, useState } from 'react'
import { writeClipboardText } from '../clipboard'
import { timeUntil } from '../../../shared/room-invite-time'
import './invite-link-row.css'

/**
 * Mount in the room owner's Share sheet between People and the member list.
 * The sheet owns the minted link and API errors. On NEW LINK, revoke the
 * previous token before minting a replacement. Keep the token in memory.
 */
export interface InviteLinkRowProps {
  /** The link as minted (`RoomInvite.url`), or null while there is none. */
  readonly url: string | null
  /** When it stops opening the room (ms epoch), or null while there is none. */
  readonly expiresAt: number | null
  /** A create or revoke is on its way: the buttons wait. */
  readonly busy: boolean
  readonly onCreate: () => void
  readonly onRevoke: () => void
  /** The clock and the clipboard, for a test; the app's own by default. */
  readonly now?: () => number
  readonly copy?: (text: string) => Promise<boolean>
}

/** How often the "expires in …" line is read again while a link is shown. */
const TICK_MS = 30_000
/** How long COPIED stands in for COPY LINK. */
const COPIED_MS = 1_500

export type Copied = 'yes' | 'no' | null

/** Copy the whole link; 'no' when no clipboard took it (the row then shows it whole, to copy by hand). */
export async function copyLink(url: string, copy: (text: string) => Promise<boolean>): Promise<Copied> {
  return (await copy(url).catch(() => false)) ? 'yes' : 'no'
}

/** What the line beside NEW LINK says. */
export function linkLine(expiresAt: number | null, now: number, copied: Copied): string {
  if (copied === 'no') return 'The link could not be copied. Select it and copy it by hand.'
  const left = expiresAt === null ? null : timeUntil(expiresAt, now)
  return left === null ? 'This link has expired.' : `expires in ${left}`
}

export interface InviteLinkRowViewProps {
  readonly url: string | null
  readonly expiresAt: number | null
  readonly busy: boolean
  readonly now: number
  readonly copied: Copied
  readonly onCreate: () => void
  readonly onRevoke: () => void
  readonly onCopy: () => void
}

/** The row as drawn, from what it is told: no clock, no clipboard, no state. */
export function InviteLinkRowView({ url, expiresAt, busy, now, copied, onCreate, onRevoke, onCopy }: InviteLinkRowViewProps): React.JSX.Element {
  if (url === null) {
    return (
      <div className="cr-invite-link">
        <span className="cr-invite-link-label">Invite link</span>
        <div className="cr-ws-dir-row cr-invite-link-row">
          <button type="button" className="cr-ws-cancel" disabled={busy} onClick={onCreate}>
            CREATE A LINK
          </button>
        </div>
      </div>
    )
  }
  const live = expiresAt !== null && timeUntil(expiresAt, now) !== null
  return (
    <div className="cr-invite-link">
      <span className="cr-invite-link-label">Invite link</span>
      {live && (
        <div className="cr-ws-dir-row">
          <input className="cr-ws-input cr-invite-link-url" type="text" readOnly value={url} aria-label="Invite link"  />
          <button type="button" className="cr-ws-dir-pick" disabled={busy} onClick={onCopy}>
            {copied === 'yes' ? 'COPIED' : 'COPY LINK'}
          </button>
        </div>
      )}
      <div className="cr-ws-dir-row cr-invite-link-row">
        <p className="cr-ws-say quiet" role="status">
          {linkLine(expiresAt, now, copied)}
        </p>
        <button type="button" className="cr-ws-cancel" disabled={busy} onClick={onCreate}>
          NEW LINK
        </button>
        {live && (
          <button type="button" className="cr-ws-cancel" disabled={busy} onClick={onRevoke}>
            REVOKE
          </button>
        )}
      </div>
    </div>
  )
}

function useNow(now: () => number, ticking: boolean): number {
  const [at, setAt] = useState(now)
  useEffect(() => {
    setAt(now())
    if (!ticking) return undefined
    const timer = window.setInterval(() => setAt(now()), TICK_MS)
    return () => window.clearInterval(timer)
  }, [now, ticking])
  return at
}

const systemNow = (): number => Date.now()

export function InviteLinkRow({ url, expiresAt, busy, onCreate, onRevoke, now = systemNow, copy = writeClipboardText }: InviteLinkRowProps): React.JSX.Element {
  const at = useNow(now, url !== null)
  const [feedback, setFeedback] = useState<{ url: string; result: Copied } | null>(null)
  const copied = feedback?.url === url ? feedback.result : null
  useEffect(() => {
    if (copied !== 'yes') return undefined
    const timer = window.setTimeout(() => setFeedback(null), COPIED_MS)
    return () => window.clearTimeout(timer)
  }, [copied, feedback])
  const onCopy = (): void => {
    if (url !== null) void copyLink(url, copy).then((result) => setFeedback({ url, result }))
  }
  return <InviteLinkRowView url={url} expiresAt={expiresAt} busy={busy} now={at} copied={copied} onCreate={onCreate} onRevoke={onRevoke} onCopy={onCopy} />
}
