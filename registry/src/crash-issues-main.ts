import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import path from 'node:path'
import { gh } from '../../scripts/ci-new-red.mjs'
import { cardsBySession, sessionOf, transcriptsSince } from './ci-pushers'
import { runCli, type CliDeps } from './crash-issues-cli'

/**
 * The crash bridge's command line (crash-issues-cli.ts), with the real world
 * wired in. Bundled to one file and run by launchd every 10 minutes on the
 * owner's Mac (registry/deploy/dev.cookrew.crash-bridge.plist):
 *
 *   npx esbuild --bundle registry/src/crash-issues-main.ts --format=esm --platform=node \
 *     --outfile=$HOME/.config/cookrew-crash-bridge/crash-issues.mjs
 *   node ~/.config/cookrew-crash-bridge/crash-issues.mjs sweep --dry-run
 */

const run: CliDeps['run'] = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, [...args], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 127
      resolve({ code, stdout: String(stdout), stderr: String(stderr) })
    })
  })

/** The card whose session made the commit; an hour's grace for a clock and a slow push. */
const who = (subject: string, committedAt: number): string | null => {
  const session = sessionOf(subject, transcriptsSince(path.join(homedir(), '.claude', 'projects'), committedAt - 60 * 60_000))
  return session === null ? null : (cardsBySession(path.join(homedir(), '.cookrew', 'workspaces')).get(session) ?? null)
}

const deps: CliDeps = {
  home: process.env.CRASH_BRIDGE_HOME ?? path.join(homedir(), '.config', 'cookrew-crash-bridge'),
  fetch: (url, init) => fetch(url, init),
  run,
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  now: () => Date.now(),
  ci: { api: gh, who },
  self: `node ${process.argv[1] ?? 'crash-issues.mjs'}`
}

void runCli(process.argv.slice(2), deps).then((code) => {
  process.exitCode = code
})
