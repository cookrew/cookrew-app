// `npm run typecheck`: two tsc runs of 1.7-2.9 GB each. Owner 12-07: "本质上是机器资源不够，把沙箱资源用起来":
// started on an agent's machine it runs on the sandbox host (`publish remote`) on this working tree as
// it is, and its output and exit code come back. CI, the host's own jobs (PUBLISH_REMOTE_JOB) and
// publish's local fallbacks (COOKREW_LOCAL_SUITE=1) run it here; so does a host that cannot be reached
// (exit 125/255).
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const PUBLISH_BIN = path.join(homedir(), '.agents', 'skills', 'publish', 'bin', 'publish')
const LOCAL = 'tsc --noEmit -p tsconfig.web.json && tsc --noEmit -p tsconfig.node.json'

export function typecheckPlace(env = process.env, { hasPublish = () => existsSync(PUBLISH_BIN) } = {}) {
  if (env.CI || env.PUBLISH_REMOTE_JOB || env.COOKREW_LOCAL_SUITE) return 'local'
  return hasPublish() ? 'remote' : 'local'
}

function runLocal() {
  const bin = path.join('node_modules', '.bin')
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` }
  return spawnSync(LOCAL, { stdio: 'inherit', shell: true, env }).status ?? 1
}

function main() {
  if (typecheckPlace() === 'remote') {
    console.error('[typecheck] on the sandbox host (COOKREW_LOCAL_SUITE=1 runs it here)')
    const status = spawnSync(PUBLISH_BIN, ['remote', '--mem', '10G', '--', 'COOKREW_LOCAL_SUITE=1 NODE_OPTIONS=--max-old-space-size=6144 npm run typecheck'], { stdio: 'inherit' }).status
    if (status !== 125 && status !== 255 && status !== null) return status
    console.error(`[typecheck] the sandbox host could not run it (exit ${status}): running it here`)
  }
  return runLocal()
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main())
