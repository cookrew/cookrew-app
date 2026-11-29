import type { CookrewApi } from '../api'
import type { AccountMachine } from '../../../shared/zoom-fleet'

/**
 * SHARE A WORKSPACE INTO A SANDBOX DEVICE, FROM THE WALL (2026-11-29): which of
 * the account's devices are sandboxes, the words, and the answers read. The
 * work is main's (main/sandbox-share/sender.ts, share:* IPC).
 */

export type ShareApi = Required<Pick<CookrewApi, 'shareStart' | 'shareList' | 'sharePatch' | 'shareApply'>> & Pick<CookrewApi, 'zoomFleetMachines'>

/** The bridge, when it can share at all (the desktop window); null on a phone or a page. */
export function shareApiOf(api: CookrewApi | null): ShareApi | null {
  if (!api || !api.shareStart || !api.shareList || !api.sharePatch || !api.shareApply) return null
  return api as ShareApi
}

export interface SandboxDevice {
  readonly id: string
  readonly name: string
  readonly online: boolean
}

/** The account's sandbox devices, by name: never this machine itself. */
export function sandboxDevicesOf(machines: readonly AccountMachine[]): SandboxDevice[] {
  return machines
    .filter((machine) => machine.sandbox && !machine.current)
    .map((machine) => ({ id: machine.id, name: machine.name, online: machine.online }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export const SHARE_COPY = {
  head: (name: string): string => `"${name}" in a sandbox`,
  lede: 'Its tracked files go to the sandbox (never untracked or ignored ones, so .env stays here), with a Claude Code agent on them. Its changes come back as a patch you review here first.',
  loading: 'Looking for sandbox devices…',
  none: 'No sandbox devices on your account. Make one under Devices → Sandboxes.',
  unreadable: 'Your devices could not be read just now.',
  task: 'First task for the agent (optional)',
  share: 'SHARE',
  again: 'SHARE AGAIN',
  sharing: 'SHARING…',
  changes: 'CHANGES',
  offline: 'offline',
  replace: 'REPLACE',
  close: 'CLOSE',
  shared: (dir: string, files: number, skipped: number): string =>
    `Shared ${files} file${files === 1 ? '' : 's'} into ${dir}.${skipped > 0 ? ` ${skipped} link${skipped === 1 ? '' : 's'} left out.` : ''}`,
  failed: 'That did not work. Try again.'
} as const

/** A refusal's sentence, from main's answer or the window's own gate. */
export function refusalOf(answer: unknown): string {
  if (typeof answer !== 'object' || answer === null) return SHARE_COPY.failed
  const why = (answer as { why?: unknown }).why
  return typeof why === 'string' && why !== '' ? why : SHARE_COPY.failed
}
