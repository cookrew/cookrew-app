import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * THE HERDR SERVER AS ITS OWN LAUNCHD JOB (macOS, 2026-12-20).
 *
 * A server spawned from cookrewd, detached or not, stays a subordinate process
 * of Cookrew.app to macOS: its responsible process is the app. When the app
 * leaves, LaunchServices ends its subordinates. Measured on 12-20, twice:
 *
 *   14:40:47  app exit(0); loginwindow "still has subordinate processes ...
 *             scheduling its subordinates' termination"; herdr: SIGTERM 14:40:49
 *   19:28:06  Dock _LSForceQuitApplication "killing subordinate ..."; herdr:
 *             SIGTERM 19:28:07, 67 panes ended, every turn cut
 *
 * A process launchd starts is responsible for itself (measured:
 * responsibility_get_pid_responsible_for_pid == its own pid), so the app's exit
 * does not reach it. The job runs once: no KeepAlive, the supervisor decides
 * when a server is started.
 *
 * A job that is running is never touched: booting it out would end a live
 * server whose probe merely answered late.
 */

export type JobState = 'absent' | 'stopped' | 'running'

export interface LaunchdSpec {
  file: string
  args: string[]
}

/** launchctl's answer: exit status, and stdout when it was read. */
export interface LaunchctlResult {
  status: number
  stdout: string
}

export interface LaunchdDeps {
  uid: number
  /** Where the job's plist is written for the moment launchd reads it. */
  dir: string
  launchctl(args: string[]): LaunchctlResult
  write(file: string, body: string): void
  remove(file: string): void
}

/**
 * One job per herdr server. Two homes can hold a session of the same name (a
 * source run beside the installed app), so the label also names where the
 * server's socket lives. launchd labels take letters, digits, dot, dash and underscore.
 */
export function herdrServerLabel(session: string, env: NodeJS.ProcessEnv): string {
  const place = createHash('sha256')
    .update([env.HOME, env.XDG_CONFIG_HOME, env.HERDR_SOCKET_PATH].map((part) => part ?? '').join('\n'))
    .digest('hex')
    .slice(0, 8)
  return `dev.cookrew.herdr-server.${session.replace(/[^A-Za-z0-9._-]/g, '_')}.${place}`
}

const xml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A plist string cannot hold a control character; such a variable is left out. */
const UNWRITABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/

export function herdrServerPlist(label: string, spec: LaunchdSpec, env: NodeJS.ProcessEnv): string {
  const variables = Object.entries(env)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !UNWRITABLE.test(entry[0]) && !UNWRITABLE.test(entry[1]))
    .map(([name, value]) => `<key>${xml(name)}</key><string>${xml(value)}</string>`)
    .join('\n')
  const words = [spec.file, ...spec.args].map((word) => `<string>${xml(word)}</string>`).join('')
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    `<key>Label</key><string>${xml(label)}</string>`,
    `<key>ProgramArguments</key><array>${words}</array>`,
    `<key>EnvironmentVariables</key><dict>\n${variables}\n</dict>`,
    '<key>RunAtLoad</key><true/>',
    // The server's panes must outlive the job's own bookkeeping.
    '<key>AbandonProcessGroup</key><true/>',
    // Terminals are typed into: no background throttling.
    '<key>ProcessType</key><string>Interactive</string>',
    '</dict></plist>',
    ''
  ].join('\n')
}

/** `launchctl print gui/<uid>/<label>`: the job's own state is the first one printed. */
export function jobStateOf(print: LaunchctlResult): JobState {
  if (print.status !== 0) return 'absent'
  const state = /^\s+state = (.+)$/m.exec(print.stdout)?.[1]?.trim()
  return state === 'running' ? 'running' : 'stopped'
}

/**
 * Start the server under launchd. True: launchd has it (started now, or already
 * running). False: launchd did not take it, and the caller starts it directly.
 */
export function startUnderLaunchd(label: string, spec: LaunchdSpec, env: NodeJS.ProcessEnv, deps: LaunchdDeps): boolean {
  const domain = `gui/${deps.uid}`
  const job = `${domain}/${label}`
  const state = jobStateOf(deps.launchctl(['print', job]))
  if (state === 'running') return true
  // A job that ran and ended is replaced, so the new server gets this start's environment.
  if (state === 'stopped') deps.launchctl(['bootout', job])
  const file = path.join(deps.dir, `${label}.plist`)
  try {
    deps.write(file, herdrServerPlist(label, spec, env))
    if (deps.launchctl(['bootstrap', domain, file]).status === 0) return true
    // Still loaded (the boot-out had not finished): start what is there.
    return state === 'stopped' && deps.launchctl(['kickstart', job]).status === 0
  } catch {
    return false
  } finally {
    // launchd has read it; the environment is not left on disk.
    try {
      deps.remove(file)
    } catch {
      // Nothing was written.
    }
  }
}

/** How long one launchctl call may take before the direct start is used instead. */
const LAUNCHCTL_MS = 4000

function launchctl(args: string[]): LaunchctlResult {
  try {
    const stdout = execFileSync('/bin/launchctl', args, { encoding: 'utf8', timeout: LAUNCHCTL_MS, stdio: ['ignore', 'pipe', 'ignore'] })
    return { status: 0, stdout }
  } catch (error) {
    const status = (error as { status?: unknown }).status
    return { status: typeof status === 'number' && status !== 0 ? status : 1, stdout: '' }
  }
}

/**
 * The real thing, on macOS only; anywhere else, and on any failure, false.
 * A test run never registers a job on the machine it runs on.
 */
export function startHerdrServerUnderLaunchd(
  session: string,
  spec: LaunchdSpec,
  env: NodeJS.ProcessEnv,
  platform = process.platform,
  underTest = process.env.VITEST !== undefined
): boolean {
  if (platform !== 'darwin' || underTest || typeof process.getuid !== 'function') return false
  return startUnderLaunchd(herdrServerLabel(session, env), spec, env, {
    uid: process.getuid(),
    dir: os.tmpdir(),
    launchctl,
    write: (file, body) => writeFileSync(file, body, { mode: 0o600 }),
    remove: (file) => rmSync(file, { force: true })
  })
}
