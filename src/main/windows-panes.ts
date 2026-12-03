import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

/**
 * A PANE ON WINDOWS, UNDER THE MYGO APP (W3, native/WINDOWS-W3.md).
 *
 * The direct backend — the only one Windows has (pty.ts · PtyManager: no tmux,
 * and herdr cannot host a terminal there) — runs `$SHELL -l -c <command>`. On
 * Windows SHELL is unset and the fallback /bin/zsh is no program, so no pane
 * could start. Under the MyGo app's daemon a pane on Windows runs PowerShell
 * instead — PowerShell 7 where it is installed, else Windows PowerShell, which
 * every Windows 10, 11 and Server has — in ConPTY (node-pty's win32 prebuild
 * picks it): the shell itself when the pane has no command, else `-Command
 * <command>` with its arguments quoted as PowerShell reads them. Its console
 * speaks UTF-8 (UTF8_CONSOLE); a Restricted execution policy, and only that,
 * is RemoteSigned for the pane's process (relaxesPolicy). Its environment has
 * one entry per name, as Windows names them without case (the inherited
 * `Path` and pane-env.ts's `PATH` would both reach the program, and which one
 * it reads is the block's order).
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

/** A variable by its name, Windows' way: in any case. */
const envValue = (env: NodeJS.ProcessEnv, name: string): string | undefined =>
  Object.entries(env).find(([key]) => key.toUpperCase() === name.toUpperCase())?.[1]

/**
 * PowerShell 7 where it is installed: pwsh.exe on PATH (its MSI, winget, the
 * Store's alias), else where its installer puts it; null without one, and a
 * pane runs Windows PowerShell.
 */
export function findPwsh(env: NodeJS.ProcessEnv, exists: (file: string) => boolean = existsSync): string | null {
  for (const raw of (envValue(env, 'PATH') ?? '').split(';')) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1')
    if (dir === '') continue
    const file = path.win32.join(dir, 'pwsh.exe')
    if (exists(file)) return file
  }
  const installed = path.win32.join(envValue(env, 'ProgramFiles') ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')
  return exists(installed) ? installed : null
}

/** The scripts' execution policy a shell sees: every scope's, and the one in effect. */
export interface PolicyProbe {
  readonly effective: string
  readonly scopes: Readonly<Record<string, string>>
}

/** What a shell is asked for its execution policy: one `Scope=Policy` line per scope, then `Effective=Policy`. */
export const POLICY_PROBE = "Get-ExecutionPolicy -List | ForEach-Object { '{0}={1}' -f $_.Scope, $_.ExecutionPolicy }; 'Effective={0}' -f (Get-ExecutionPolicy)"

export function parsePolicyProbe(out: string): PolicyProbe | null {
  const scopes: Record<string, string> = {}
  for (const line of out.split(/\r?\n/)) {
    const found = /^\s*([A-Za-z]+)=([A-Za-z]+)\s*$/.exec(line)
    if (found) scopes[found[1]] = found[2]
  }
  const effective = scopes.Effective
  if (effective === undefined) return null
  delete scopes.Effective
  return { effective, scopes }
}

/**
 * The coordinator's rule (11:42): a pane relaxes the execution policy only
 * where it is Restricted — the Windows client's default, under which npm's
 * .ps1 shims (codex, claude from npm) and the user's own profile cannot run —
 * and no group policy sets one: then the pane's process takes RemoteSigned,
 * which runs local scripts and still stops downloaded ones (Windows Server's
 * and most developers' setting). A policy the user or an administrator chose
 * (AllSigned, …) is left as it is, and so is one a group policy sets, which
 * would override the process's and say so in the pane. Not known: not relaxed.
 */
export const relaxesPolicy = (probe: PolicyProbe | null): boolean =>
  probe !== null &&
  probe.effective === 'Restricted' &&
  (probe.scopes.MachinePolicy ?? 'Undefined') === 'Undefined' &&
  (probe.scopes.UserPolicy ?? 'Undefined') === 'Undefined'

type RunSync = (file: string, args: readonly string[], options: { encoding: 'utf8'; timeout: number; windowsHide: boolean }) => string

/** Asks a shell for its execution policy; null when it does not answer. */
export function probePolicy(shell: string, run: RunSync = execFileSync as RunSync): PolicyProbe | null {
  try {
    return parsePolicyProbe(run(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', POLICY_PROBE], { encoding: 'utf8', timeout: 10_000, windowsHide: true }))
  } catch {
    return null
  }
}

/** How this daemon's panes start on Windows: the shell, and whether its policy is relaxed. */
export interface WindowsPaneLaunch {
  readonly file: string
  readonly relax: boolean
}

let launch: WindowsPaneLaunch | null = null

/** The panes' shell and policy, found the first time a pane starts (one probe of a second or less), then kept. */
export function windowsPaneLaunch(env: NodeJS.ProcessEnv = process.env): WindowsPaneLaunch {
  if (launch === null) {
    const file = findPwsh(env) ?? windowsPowerShell(env)
    launch = { file, relax: relaxesPolicy(probePolicy(file)) }
  }
  return launch
}

/** Forgets the panes' shell (tests). */
export function forgetWindowsPaneLaunch(): void {
  launch = null
}

/**
 * The pane's console speaks UTF-8 both ways (as chcp 65001 does), and
 * PowerShell writes UTF-8 to programs it pipes to: Windows PowerShell keeps
 * the OEM code page (437, 936, …), where a program writing UTF-8 bytes shows
 * garbage. A program writing through the console (node's) is right either way.
 */
export const UTF8_CONSOLE = '$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)'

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

/**
 * A pane's PowerShell arguments: the shell itself (its console set to UTF-8,
 * then interactive), or one running the command with its arguments and
 * exiting with its code; RemoteSigned for this process when relax says so
 * (relaxesPolicy).
 */
export function windowsPaneArgs(command: string | null, args: readonly string[] = [], options: { readonly relax?: boolean } = {}): string[] {
  const head = options.relax ? ['-NoLogo', '-ExecutionPolicy', 'RemoteSigned'] : ['-NoLogo']
  if (command === null || command.trim() === '') return [...head, '-NoExit', '-Command', UTF8_CONSOLE]
  const line = args.length > 0 ? `${command} ${args.map(powerShellQuote).join(' ')}` : command
  return [...head, '-Command', `${UTF8_CONSOLE}; ${line}; exit $LASTEXITCODE`]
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
