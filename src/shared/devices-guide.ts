import { codexInstallLine } from './route-lines'
import { WINDOWS_INSTALL } from './windows-lines'

/**
 * YOUR COMPUTERS, ONE MODEL LOGIN (lane Magpie, new-user guide). Four steps, the
 * same in the first run and in Launch settings:
 *
 *   1. computers: this computer signed in, and the others added to the account
 *      (the account sheet's Add a computer, a one-time join code);
 *   2. agents: Claude Code or Codex on each computer, one runnable line each,
 *      chosen by that computer's own system;
 *   3. model: one computer logs into a model, through Magpie;
 *   4. use: every other computer uses that one's Magpie, sealed
 *      (main/magpie-remote/), once both switches are on.
 *
 * A step is marked done only on what this computer can see; nothing is assumed.
 */

export type GuideOs = 'darwin' | 'linux' | 'win32' | 'other'

export interface GuideDesktop {
  readonly id: string
  readonly name: string
  readonly online: boolean
  /** Set when this computer uses that one's Magpie. */
  readonly providerId: string | null
  readonly os: GuideOs | null
  readonly arch: string | null
  /** Why it is not connected by itself yet (magpie-remote/auto-connect.ts), or null. */
  readonly note?: string | null
}

export interface HarnessLine {
  readonly harness: 'claude' | 'codex'
  readonly name: string
  /** A line that runs as it stands on that computer; null where there is none to give. */
  readonly line: string | null
}

const CLAUDE_INSTALL = 'curl -fsSL https://claude.ai/install.sh | bash'

/** The install lines for a computer, by its own system: Codex from its release, so no npm is needed. */
export function harnessLines(os: GuideOs | null, arch: string | null): HarnessLine[] {
  if (os === null || os === 'other') return []
  if (os === 'win32') {
    return [
      { harness: 'claude', name: 'Claude Code', line: WINDOWS_INSTALL.claude },
      { harness: 'codex', name: 'Codex', line: WINDOWS_INSTALL.codex }
    ]
  }
  return [
    { harness: 'claude', name: 'Claude Code', line: CLAUDE_INSTALL },
    { harness: 'codex', name: 'Codex', line: arch === null ? null : codexInstallLine(os, arch) }
  ]
}

