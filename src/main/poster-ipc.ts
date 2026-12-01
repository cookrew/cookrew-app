// A SHARE POSTER LEAVING THE APP (renderer share/poster-deliver.ts).
//
// The renderer draws the picture; main is only the way out: the clipboard
// (Electron's takes an image whatever the window's focus), a save dialog, and
// on macOS the system share menu, which lists AirDrop, Messages and any IM
// that installs a share extension. Electron stays behind PosterDeps so the
// checks on what crosses the bridge are unit-tested without it.

/** The one channel, as a declared table (tests/ipc-channels.test.ts reads it). */
export const POSTER_CHANNELS = ['poster:image'] as const
export const POSTER_CHANNEL = POSTER_CHANNELS[0]

export type PosterAction = 'copy' | 'save' | 'share'

export type PosterResult = { ok: true; path?: string } | { ok: false; reason: PosterRefusal }

export type PosterRefusal = 'bad_action' | 'bad_image' | 'too_large' | 'cancelled' | 'unsupported' | 'failed'

export interface PosterDeps {
  platform: NodeJS.Platform
  /** Put the PNG on the clipboard; false when the bytes decode to nothing. */
  copyPng: (png: Buffer) => boolean
  /** Ask where to save; null when the person cancels. */
  pickSavePath: (fileName: string) => Promise<string | null>
  writeFile: (path: string, data: Buffer) => Promise<void>
  /** A scratch path for the share menu's file. */
  scratchPath: (fileName: string) => Promise<string>
  /** Pop the system share menu over the app window for one file. */
  shareFile: (path: string) => void
  /** Print a path the way the person reads it (~ for home). */
  display: (path: string) => string
}

/** The largest picture accepted: 16M pixels of PNG stays far under this. */
export const POSTER_MAX_BYTES = 96 * 1024 * 1024
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const ACTIONS: readonly PosterAction[] = ['copy', 'save', 'share']

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length > PNG_MAGIC.length && PNG_MAGIC.every((b, i) => bytes[i] === b)
}

/** A plain file name ending in .png: no folders, nothing hidden, nothing a shell or a file system would read twice. */
export function safePosterName(name: unknown): string {
  const raw = typeof name === 'string' ? name : ''
  const base = raw.split(/[\\/]/).pop() ?? ''
  const clean = base
    .replace(/[^\w.-]/g, '-')
    .replace(/^[.-]+/, '')
    .replace(/\.png$/i, '')
    .slice(0, 80)
  return `${clean || 'cookrew-share'}.png`
}

export function posterHandler(deps: PosterDeps) {
  return async (action: unknown, bytes: unknown, fileName: unknown): Promise<PosterResult> => {
    if (typeof action !== 'string' || !ACTIONS.includes(action as PosterAction)) return { ok: false, reason: 'bad_action' }
    if (!(bytes instanceof Uint8Array)) return { ok: false, reason: 'bad_image' }
    if (bytes.length > POSTER_MAX_BYTES) return { ok: false, reason: 'too_large' }
    if (!isPng(bytes)) return { ok: false, reason: 'bad_image' }
    const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const name = safePosterName(fileName)
    try {
      if (action === 'copy') {
        return deps.copyPng(png) ? { ok: true } : { ok: false, reason: 'bad_image' }
      }
      if (action === 'save') {
        const target = await deps.pickSavePath(name)
        if (target === null) return { ok: false, reason: 'cancelled' }
        await deps.writeFile(target, png)
        return { ok: true, path: deps.display(target) }
      }
      if (deps.platform !== 'darwin') return { ok: false, reason: 'unsupported' }
      const scratch = await deps.scratchPath(name)
      await deps.writeFile(scratch, png)
      deps.shareFile(scratch)
      return { ok: true }
    } catch (error) {
      console.error(`[cookrew] poster ${action} failed:`, error)
      return { ok: false, reason: 'failed' }
    }
  }
}

export function registerPosterIpc(
  register: (channel: string, handler: (...args: unknown[]) => unknown) => void,
  deps: PosterDeps
): void {
  const handle = posterHandler(deps)
  register(POSTER_CHANNEL, (action, bytes, fileName) => handle(action, bytes, fileName))
}
