import path from 'node:path'

/**
 * A PANE ON WINDOWS, UNDER THE MYGO APP (W3, native/WINDOWS-W3.md).
 *
 * The direct backend — the only one Windows has (pty.ts · PtyManager: no tmux,
 * and herdr cannot host a terminal there) — runs `$SHELL -l -c <command>`. On
 * Windows SHELL is unset and the fallback /bin/zsh is no program, so no pane
 * could start. Under the MyGo app's daemon a pane on Windows runs Windows
 * PowerShell instead, which every Windows 10, 11 and Server has, in ConPTY
 * (node-pty's win32 prebuild picks it): the shell itself when the pane has no
 * command, else `-Command <command>` with its arguments quoted as PowerShell
 * reads them. Its environment has one entry per name, as Windows names them
 * without case (the inherited `Path` and pane-env.ts's `PATH` would both reach
 * the program, and which one it reads is the block's order).
 *
 * Only the MyGo daemon on Windows does any of this (setWindowsPanes, decided
 * once at boot in index.ts): the Electron Windows build, which runs main in
 * Electron and never as the daemon, keeps what it had.
 */

/** Whether this process is the MyGo app's daemon: its electron (daemon/electron-shim.ts) says so; Electron's app never does. */
export const runsAsDaemon = (app: unknown): boolean => (app as { runsAsDaemon?: unknown } | null)?.runsAsDaemon === true

let windowsPanes = false

/** Panes run as on Windows under the MyGo app (index.ts, once, at boot). */
export function setWindowsPanes(on: boolean): void {
  windowsPanes = on
}

/** Whether panes run in PowerShell with a Windows environment (setWindowsPanes). */
export const windowsPanesOn = (): boolean => windowsPanes

/** Windows PowerShell, by the system's root: in every Windows since 7, whatever PATH says. */
export function windowsPowerShell(env: NodeJS.ProcessEnv): string {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? 'C:\\Windows'
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/**
 * One argument as PowerShell reads it: bare when it is plain — a word starting
 * with a letter, `_`, `.` or a slash, or digits alone (1GB or 0x10 bare would be
 * numbers PowerShell computes) — else in single quotes, where nothing is
 * special but the quote itself, which doubles, the typographic ones PowerShell
 * also takes for quotes (‘ ’ ‚ ‛) included.
 */
export function powerShellQuote(value: string): string {
  if (/^(?:[A-Za-z_./\\][A-Za-z0-9_./\\:=+-]*|[0-9]+)$/.test(value)) return value
  return `'${value.replace(/['‘’‚‛]/g, (quote) => quote + quote)}'`
}

/** A pane's PowerShell arguments: the shell itself, or one running the command with its arguments. */
export function windowsPaneArgs(command: string | null, args: readonly string[] = []): string[] {
  if (command === null || command.trim() === '') return ['-NoLogo']
  const line = args.length > 0 ? `${command} ${args.map(powerShellQuote).join(' ')}` : command
  return ['-NoLogo', '-Command', line]
}

/**
 * One entry per name, Windows' way: names differ only in case are one, the
 * later value wins and the first spelling stays (the system's `Path`, with
 * pane-env.ts's value). Undefined values are dropped.
 */
export function windowsEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const byName = new Map<string, [string, string]>()
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue
    const name = key.toUpperCase()
    byName.set(name, [byName.get(name)?.[0] ?? key, value])
  }
  return Object.fromEntries(byName.values())
}
