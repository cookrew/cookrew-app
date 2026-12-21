// A Linux machine of the fixture with no window: the release's own daemon, its
// owner link (fd 3, src/main/daemon/owner-link.ts) carried on this process's
// stdin and stdout so the fixture drives it from outside the container, as the
// native app would. Run by the release's own node: /release/cookrewd owner-bridge.mjs
import { spawn } from 'node:child_process'

const daemon = spawn('/release/cookrewd', ['/release/resources/app/out/daemon/index.js'], {
  env: process.env,
  // The daemon's logs go to stderr: stdout is the owner link.
  stdio: ['pipe', 2, 2, 'pipe']
})
const link = daemon.stdio[3]
process.stdin.pipe(link)
link.pipe(process.stdout)
// The fixture letting go ends the daemon, as the app's leash does (COOKREWD_PARENT_PIPE).
process.stdin.on('end', () => daemon.stdin.end())
daemon.on('exit', (code, signal) => {
  process.stderr.write(`owner-bridge: the daemon exited (${code ?? signal})\n`)
  process.exit(code ?? 1)
})
