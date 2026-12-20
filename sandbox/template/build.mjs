// Builds the E2B template `cookrew-device` on a sandbox host (E2B Embed).
//
//   node sandbox/template/build.mjs --cookrew <dir> [--node <dir>] [--magpie <file>] [--env <file>]
//
// --cookrew  a built Cookrew. The MyGo build (start.sh runs it): the release's
//            Cookrew-<version>-linux-x64.tar.gz (`npm run dist:linux`, mygo-graft-linux.cjs),
//            or that archive unpacked. Still taken, for Electron: a linux-unpacked folder with
//            its `cookrew` binary, or a source tree after `npm ci && npm run build`.
// --node     a Node install whose bin/ holds claude and codex (default: ~/.local/node).
// --magpie   the Magpie binary (default: ~/.local/bin/magpie).
// --env      the Embed SDK settings, `export E2B_*=` lines (default: ~/.e2b-embed/env.sh).
// --alias    the template's name (default: cookrew-device, the one every host starts:
//            src/main/sandbox-host/vm-boot.ts · SANDBOX_TEMPLATE). Another name builds a test
//            template beside it, e.g. cookrew-device-mygo-test, and leaves the live one alone.
//
// No account, key or token goes into the template: a sandbox joins the account at boot with a
// one-time code the host writes into it (src/main/sandbox-host).
import { Template, defaultBuildLogger } from 'e2b'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cookrewKind, mygoProblems, unpackCookrew } from './cookrew-folder.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

/**
 * THE TEMPLATE'S VERSION, written to /opt/cookrew-boot/version. A host runs a
 * Cookrew Cloud order only in a template at least shared/sandbox.ts ·
 * CLOUD_BOOT_TEMPLATE_VERSION (2: its Cookrew boots boot.json `cloud`).
 * Raised whenever the boot contract between host and template changes.
 */
export const TEMPLATE_VERSION = 2
const VERSION_FILE = '/opt/cookrew-boot/version'
const HOME = homedir()

/** The name hosts start sandboxes from: build.mjs replaces it unless --alias names another. */
export const LIVE_ALIAS = 'cookrew-device'

/**
 * The template's alias for --alias, LIVE_ALIAS when none is given. E2B's aliases are lower-case
 * letters, digits and dashes; anything else is refused before an image is built.
 */
export function templateAlias(given) {
  if (given === undefined) return LIVE_ALIAS
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(given)) throw new Error(`--alias ${JSON.stringify(given)}: lower-case letters, digits and dashes, up to 63`)
  return given
}

function args(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error(`bad argument ${argv[i]}`)
    out[argv[i].slice(2)] = argv[i + 1]
  }
  return out
}

/** `export E2B_X=value` lines -> connection options. Values are never printed. */
export function readEmbedEnv(file) {
  const env = {}
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^export (E2B_[A-Z_]+)=(.*)$/)
    if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
  }
  if (!env.E2B_API_KEY || !env.E2B_API_URL) throw new Error(`${file} has no E2B_API_KEY / E2B_API_URL`)
  return { apiKey: env.E2B_API_KEY, apiUrl: env.E2B_API_URL, ...(env.E2B_SANDBOX_URL ? { sandboxUrl: env.E2B_SANDBOX_URL } : {}) }
}

const APT = [
  'ca-certificates', 'curl', 'git', 'tmux', 'procps', 'iproute2', 'python3', 'xz-utils',
  'xvfb', 'xauth', 'dbus-x11', 'libgtk-3-0t64', 'libnss3', 'libasound2t64', 'libgbm1',
  'libxss1', 'libxtst6', 'libsecret-1-0', 'libwebkit2gtk-4.1-0', 'fonts-dejavu-core',
  // Remote desktop (owner 2026-12-03): the hand that clicks and types on :99 is xdotool
  // (linux-input.ts), and the Windows tab asks X through xdotool + xprop (linux-windows.ts).
  // Without them a sandbox's screen card is view-only. The machine switch stays the owner's.
  'xdotool', 'x11-utils'
]

/**
 * A CHROME FOR BROWSER CARDS (2026-12-20). Pages are run by a headless Chrome the
 * app finds at /usr/bin/google-chrome (src/main/headless-chrome.ts · findChrome); the
 * template had none, so in every sandbox `cookrew browser …` answered nothing: an
 * agent there spent 142 of 148 tool calls finding that out, and the day's model
 * credit with them. Google's stable build, with CJK fonts for the pages it draws.
 * The last line fails the build when the binary is not where the app looks.
 */
const CHROME_DEB = 'https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb'
export const CHROME_PATH = '/usr/bin/google-chrome'
const CHROME_INSTALL = [
  `curl -fsSL -o /tmp/chrome.deb ${CHROME_DEB}`,
  'apt-get update',
  'DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends /tmp/chrome.deb fonts-noto-cjk',
  'rm -f /tmp/chrome.deb',
  'rm -rf /var/lib/apt/lists/*',
  `test -x ${CHROME_PATH}`
]

const tar = (from, to, excludes, members = ['.']) =>
  execFileSync('tar', ['-czf', to, ...excludes.flatMap((e) => ['--exclude', e]), '-C', from, ...members], { stdio: 'inherit' })

/**
 * WHAT OF A COOKREW FOLDER GOES INTO EVERY VM. Agents in the VM read anything shipped, so this is
 * an allowlist: a linux-unpacked build is shipped whole (it is only the app), a source tree only the
 * pieces the app runs from. A secret-looking file at the top refuses the build outright.
 */
export function cookrewMembers(dir) {
  if (existsSync(path.join(dir, 'cookrew'))) {
    for (const risky of ['.env', '.env.local', '.npmrc', '.claude']) {
      if (existsSync(path.join(dir, risky))) throw new Error(`${path.join(dir, risky)} exists: refusing to ship it into sandboxes`)
    }
    return ['.']
  }
  const needed = ['package.json', 'out', 'node_modules', 'resources']
  for (const need of needed) {
    if (!existsSync(path.join(dir, need))) throw new Error(`${dir} has no ${need}: build Cookrew first (npm ci && npm run build)`)
  }
  return [...needed, ...['cli', 'LICENSE'].filter((extra) => existsSync(path.join(dir, extra)))]
}

/**
 * THE cookrew-device IMAGE, step by step, from the build context ctx (what main() writes
 * there: node.tgz, magpie, start.sh, version, home.tgz, cookrew.tgz).
 */
export function deviceTemplate(ctx) {
  // Everything a release does not change first, Cookrew LAST: the layers before it stay
  // cached, so a new Cookrew rebuilds only its own two steps (the copy and the unpack)
  // instead of every step after an early copy.
  return Template({ fileContextPath: ctx })
    .fromImage('ubuntu:24.04')
    .setUser('root')
    .aptInstall(APT, { noInstallRecommends: true })
    .copy('node.tgz', '/opt/')
    .copy('magpie', '/usr/local/bin/magpie', { mode: 0o755 })
    .copy('start.sh', '/opt/cookrew-boot/start.sh', { mode: 0o755 })
    .copy('version', VERSION_FILE, { mode: 0o644 })
    .copy('home.tgz', '/opt/')
    .runCmd([
      'mkdir -p /opt/node',
      'tar -xzf /opt/node.tgz -C /opt/node && rm /opt/node.tgz',
      'ln -sf /opt/node/bin/node /opt/node/bin/npm /opt/node/bin/npx /opt/node/bin/claude /opt/node/bin/codex /usr/local/bin/',
      // The first-run answers: Claude's onboarding and bypass consent, tmux and Magpie remote on.
      'tar -xzf /opt/home.tgz -C /home/user && rm /opt/home.tgz && chown -R user:user /home/user',
      'mkdir -p /home/user/work && chown user:user /home/user/work'
    ])
    .setUser('user')
    .setEnvs({ DISPLAY: ':99', PATH: '/opt/node/bin:/usr/local/bin:/usr/bin:/bin' })
    .setWorkdir('/home/user')
    // Chrome after every layer there already was: adding it rebuilt none of them.
    .runCmd(CHROME_INSTALL, { user: 'root' })
    // COOKREW, LAST, as root (the sandbox's own user stays the default).
    .copy('cookrew.tgz', '/opt/', { user: 'root' })
    .runCmd(
      [
        'mkdir -p /opt/cookrew',
        'tar -xzf /opt/cookrew.tgz -C /opt/cookrew && rm /opt/cookrew.tgz',
        // The SDK joins these with &&, so none ends in `; true`: that would let a failed
        // unpack build a template with no Cookrew in it.
        // The MyGo app and its daemon's node are root's: tar keeps the building host's uid,
        // which may be the VM's own user, and an agent must not swap what the app runs.
        'if [ -x /opt/cookrew/cookrewd ]; then chown -R root:root /opt/cookrew; fi',
        // Electron's setuid sandbox helper must be root-owned 4755, or Electron aborts at start
        // (an Electron build only: the MyGo folder has none).
        'for f in /opt/cookrew/chrome-sandbox /opt/cookrew/node_modules/electron/dist/chrome-sandbox; do if [ -f "$f" ]; then chown root:root "$f" && chmod 4755 "$f"; fi; done'
      ],
      { user: 'root' }
    )
}

async function main() {
  const a = args(process.argv.slice(2))
  if (!a.cookrew) throw new Error('--cookrew <folder or Cookrew-<version>-linux-x64.tar.gz> is required')
  templateAlias(a.alias) // a bad name is refused before anything is unpacked or uploaded
  const unpacked = mkdtempSync(path.join(tmpdir(), 'cookrew-device-app-'))
  try {
    await buildTemplate(a, unpackCookrew(path.resolve(a.cookrew), unpacked))
  } finally {
    rmSync(unpacked, { recursive: true, force: true })
  }
}

async function buildTemplate(a, cookrew) {
  const alias = templateAlias(a.alias)
  const kind = cookrewKind(cookrew)
  if (kind === 'mygo') {
    const problems = mygoProblems(cookrew)
    if (problems.length > 0) throw new Error(`${cookrew} is not a whole Linux x64 MyGo build:\n  ${problems.join('\n  ')}`)
  } else {
    process.stdout.write(`note: ${cookrew} is ${kind === 'electron' ? 'an Electron build' : 'a source tree'}: the template's Cookrew will be Electron, not MyGo\n`)
  }
  const node = path.resolve(a.node ?? path.join(HOME, '.local/node'))
  const magpie = path.resolve(a.magpie ?? path.join(HOME, '.local/bin/magpie'))
  const conn = readEmbedEnv(a.env ?? path.join(HOME, '.e2b-embed/env.sh'))
  for (const need of [cookrew, path.join(node, 'bin/claude'), magpie]) {
    if (!existsSync(need)) throw new Error(`missing ${need}`)
  }

  const ctx = mkdtempSync(path.join(tmpdir(), 'cookrew-device-'))
  try {
    // npm's per-prefix config may hold a token: never shipped.
    tar(node, path.join(ctx, 'node.tgz'), ['./etc/npmrc'])
    tar(cookrew, path.join(ctx, 'cookrew.tgz'), ['.npmrc', '.env'], cookrewMembers(cookrew))
    copyFileSync(magpie, path.join(ctx, 'magpie'))
    copyFileSync(path.join(here, 'start.sh'), path.join(ctx, 'start.sh'))
    writeFileSync(path.join(ctx, 'version'), `${TEMPLATE_VERSION}\n`)
    tar(path.join(here, 'home'), path.join(ctx, 'home.tgz'), [])

    const template = deviceTemplate(ctx)

    const t0 = Date.now()
    const info = await Template.build(template, {
      alias,
      cpuCount: 2,
      // Measured 2026-11-29: Cookrew + one Claude agent used 738 MB in a 3 GB VM.
      memoryMB: 2048,
      // `minFreeDiskMb`, not `diskSizeMB`: the SDK ignores keys it does not know.
      minFreeDiskMb: 8192,
      ...conn,
      onBuildLogs: defaultBuildLogger({ minLevel: 'info' })
    })
    process.stdout.write(`built ${info.templateId} alias=${alias}${alias === LIVE_ALIAS ? ' (THE LIVE TEMPLATE)' : ''} (${kind}) in ${Math.round((Date.now() - t0) / 1000)} s\n`)
  } finally {
    rmSync(ctx, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`template build failed: ${error?.message ?? error}\n`)
    process.exit(1)
  })
}
