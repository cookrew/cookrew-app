// WHERE A FINISHED POSTER GOES: onto the clipboard, into a file, or out
// through the system's share menu, depending on what this surface can do.
//
// The Mac app asks main (poster-ipc.ts): Electron's clipboard takes an image
// whatever the window's focus, a save dialog names the file, and macOS's own
// share menu lists AirDrop, Messages and any IM that installs a share
// extension. A phone's browser has none of that, but it has the Web Share
// API, which opens the same sheet WeChat and Telegram sit in.

import { cookrew } from '../api'
import { hostPlatform } from '../../../shared/machine-words'

export type PosterAction = 'copy' | 'share' | 'save'

export const POSTER_ACTION_LABEL: Record<PosterAction, string> = {
  copy: 'Copy picture',
  share: 'Share…',
  save: 'Save…'
}

export interface PosterSurface {
  /** Main's poster bridge is here (the desktop app's own window). */
  bridge: boolean
  /** The host is macOS: main can pop the system share menu. */
  mac: boolean
  /** The browser can hand a PNG file to the system share sheet. */
  webShare: boolean
  /** The browser can put a PNG on the clipboard. */
  webClipboard: boolean
}

/**
 * The actions this surface offers, the one you most likely want first. On a
 * computer that is Copy (paste into the IM window that is already open); on a
 * phone it is Share, because the share sheet IS how a phone reaches WeChat.
 */
export function posterActions(surface: PosterSurface): PosterAction[] {
  if (surface.bridge) return surface.mac ? ['copy', 'share', 'save'] : ['copy', 'save']
  const actions: PosterAction[] = []
  if (surface.webShare) actions.push('share')
  if (surface.webClipboard) actions.push('copy')
  actions.push('save')
  return actions
}

export type PosterOutcome = { ok: true; message: string | null } | { ok: false; message: string }

const bridge = (): ReturnType<typeof cookrew>['posterImage'] => cookrew().posterImage

const sampleFile = (): File => new File([new Uint8Array(1)], 'poster.png', { type: 'image/png' })

/** What this page can do with a picture, read from the page itself. */
export function readPosterSurface(): PosterSurface {
  const nav = typeof navigator === 'undefined' ? undefined : navigator
  let webShare = false
  try {
    webShare = typeof nav?.share === 'function' && typeof nav.canShare === 'function' && nav.canShare({ files: [sampleFile()] })
  } catch {
    webShare = false
  }
  return {
    bridge: typeof bridge() === 'function',
    mac: hostPlatform() === 'darwin',
    webShare,
    webClipboard: typeof nav?.clipboard?.write === 'function' && typeof ClipboardItem === 'function'
  }
}

/** The sentence a finished action leaves under the buttons. */
export function outcomeMessage(action: PosterAction, path?: string): string | null {
  if (action === 'copy') return 'Copied. Paste it into WeChat, Slack or Telegram.'
  if (action === 'save') return path ? `Saved to ${path}` : 'Saved.'
  return null
}

function bridgeFailure(reason: string): string {
  if (reason === 'cancelled') return ''
  if (reason === 'not_owner') return 'Only this Mac’s own window can share a picture.'
  if (reason === 'unsupported') return 'This computer has no share menu. Copy or save the picture instead.'
  return 'The picture could not be shared. Try Copy or Save.'
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Send the picture where the person asked. Never throws: every failure is a sentence. */
export async function deliverPoster(action: PosterAction, blob: Blob, fileName: string): Promise<PosterOutcome> {
  const viaMain = bridge()
  try {
    if (viaMain) {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      const result = await viaMain(action, bytes, fileName)
      if (result.ok) return { ok: true, message: outcomeMessage(action, result.path) }
      const message = bridgeFailure(result.reason)
      return message ? { ok: false, message } : { ok: true, message: null }
    }
    if (action === 'share') {
      await navigator.share({ files: [new File([blob], fileName, { type: 'image/png' })] })
      return { ok: true, message: null }
    }
    if (action === 'copy') {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      return { ok: true, message: outcomeMessage('copy') }
    }
    downloadBlob(blob, fileName)
    return { ok: true, message: outcomeMessage('save') }
  } catch (error) {
    // Closing the share sheet without picking anyone is a choice, not a failure.
    if (error instanceof DOMException && error.name === 'AbortError') return { ok: true, message: null }
    console.error('Poster delivery failed:', error)
    return { ok: false, message: 'The picture could not be shared. Try Save instead.' }
  }
}
