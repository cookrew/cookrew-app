// Starts one sandbox from a template and uses it the way an agent does. Run on a sandbox host,
// from the folder template builds run in (its node_modules holds the e2b SDK):
//
//   node template-probe.mjs <alias> <sha256 of the archive's cookrew binary>
//
// Exits 0 only when every line below holds; template-follow.sh makes a template live on that.
//   the app binary is the archive's
//   a Chrome is where the app looks for one
//   start.sh starts the app, and a second start.sh is not refused (its lock is not left held)
//   `cookrew browser create | text | fill` answer, and the page holds what was filled
//   (with no agent to send them as: the app has started a Chrome of its own, and Chrome draws a page)
import { Sandbox } from 'e2b'

const [alias, wantSha] = process.argv.slice(2)
if (!alias || !/^[0-9a-f]{64}$/.test(wantSha ?? '')) {
  console.error('usage: node template-probe.mjs <alias> <sha256 of cookrew>')
  process.exit(64)
}

const PAGE = 'data:text/html,<input id=q><p id=o>hello sandbox</p>'
const failed = []
const sbx = await Sandbox.create(alias, { timeoutMs: 240_000 })

async function run(cmd, ms = 90_000) {
  try {
    const r = await sbx.commands.run(cmd, { timeoutMs: ms })
    return r.stdout.trim()
  } catch (error) {
    return `ERR ${String(error?.message ?? error).slice(0, 300)}`
  }
}

async function check(name, cmd, holds) {
  const at = Date.now()
  const got = await run(cmd)
  const ok = holds(got)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got.split('\n').pop()?.slice(0, 160)} (${Date.now() - at} ms)`)
  if (!ok) failed.push(name)
}

try {
  await check('binary', "sha256sum /opt/cookrew/cookrew | cut -d' ' -f1", (got) => got === wantSha)
  await check('chrome', '/usr/bin/google-chrome --version', (got) => /^Google Chrome \d+/.test(got))
  await check('start', '/opt/cookrew-boot/start.sh', (got) => got.endsWith('started'))
  await check('cli', 'for i in $(seq 1 60); do ls /tmp/cookrew-runtime-*/cookrew.sock >/dev/null 2>&1 && break; sleep 0.5; done; ls /tmp/cookrew-runtime-*/cookrew | head -1', (got) => got.endsWith('/cookrew'))
  await check('second start', '/opt/cookrew-boot/start.sh 2>&1', (got) => got.endsWith('started'))
  const cli = '$(ls /tmp/cookrew-runtime-*/cookrew | head -1)'
  // An agent's commands name their card. A sandbox started here never joined an account, and
  // from 0.8.166 it has no agent until it does: then the app's own Chrome is what is looked for.
  const who = await run(`for i in $(seq 1 10); do n=$(${cli} list --all 2>/dev/null | grep -o '^ *- "[^"]*"' | head -1 | cut -d'"' -f2); [ -n "$n" ] && break; sleep 0.5; done; echo "$n"`)
  if (who === '' || who.startsWith('ERR')) {
    await check('app runs a Chrome', "for i in $(seq 1 80); do n=$(pgrep -c -f 'chrome.*--remote-debugging' || true); [ \"$n\" -gt 0 ] && break; sleep 0.5; done; echo \"$n\"", (got) => Number(got) > 0)
    await check('chrome draws a page', `/usr/bin/google-chrome --headless=new --disable-gpu --dump-dom '${PAGE}' 2>/dev/null`, (got) => got.includes('hello sandbox'))
  } else {
    const as = `${cli} --as "${who}"`
    await check('browser create', `${as} browser create '${PAGE}' Probe 2>&1`, (got) => /Created browser/.test(got))
    await check('browser text', `${as} browser text Probe '#o' 2>&1`, (got) => got.endsWith('hello sandbox'))
    await check('browser fill', `${as} browser fill Probe '#q' 'typed by an agent' 2>&1`, (got) => /Filled/.test(got))
    await check('browser read back', `${as} browser evaluate Probe 'document.querySelector("#q").value' 2>&1`, (got) => got.endsWith('typed by an agent'))
  }
} finally {
  await sbx.kill().catch(() => {})
}

if (failed.length > 0) {
  console.error(`template ${alias}: ${failed.length} failed: ${failed.join(', ')}`)
  process.exit(1)
}
console.log(`template ${alias}: all held`)
