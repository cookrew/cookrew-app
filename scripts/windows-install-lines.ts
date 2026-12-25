/**
 * EVERY WINDOWS INSTALL LINE, RUN FOR REAL (shared/windows-lines.ts).
 *
 * On a Windows machine to spare (a CI runner): each line is typed into the pane
 * Cookrew itself would open (main/windows-panes.ts, ConPTY), as the Setup card types
 * it. The tool must then be found by the check the first run uses, on the PATH a pane
 * would get, and must answer. It installs real software and changes the user's PATH.
 *
 * Not from Git Bash: its own tar comes first on the PATH there, and Codex's installer means Windows'.
 *
 *   npx vite-node scripts/windows-install-lines.ts [claude codex …]
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node-pty'
import { addPaneDirs, installerDirs, panePath } from '../src/main/pane-path'
import { readLoginShellDirs } from '../src/main/preflight'
import { programFiles } from '../src/main/program-files'
import { windowsEnv, windowsPaneArgs, windowsPaneLaunch } from '../src/main/windows-panes'
import { WINDOWS_INSTALL, windowsArch, windowsMagpieLine, windowsOpencodeLine } from '../src/shared/windows-lines'

const arch = windowsArch(process.arch)
const LINES: Readonly<Record<string, readonly [bin: string, line: string]>> = {
  claude: ['claude', WINDOWS_INSTALL.claude],
  codex: ['codex', WINDOWS_INSTALL.codex],
  agy: ['agy', WINDOWS_INSTALL.agy],
  devin: ['devin', WINDOWS_INSTALL.devin],
  pi: ['pi', WINDOWS_INSTALL.pi],
  opencode: ['opencode', windowsOpencodeLine(arch)],
  'opencode-npm': ['opencode', WINDOWS_INSTALL.opencodeNpm],
  magpie: ['magpie', windowsMagpieLine(arch)],
  ollama: ['ollama', WINDOWS_INSTALL.ollama]
}
const LINE_MS = 8 * 60_000
/** Quiet this long with the tool there: the line has ended, or waits for a person's word. */
const QUIET_MS = 12_000
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
// eslint-disable-next-line no-control-regex
const plain = (text: string): string => text.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\^_=>])/g, '').replace(/\r/g, '')

const where = (bin: string): string | null =>
  panePath().split(path.delimiter).flatMap((dir) => (dir === '' ? [] : programFiles(bin).map((file) => path.join(dir, file)))).find((file) => existsSync(file)) ?? null

async function run(name: string): Promise<boolean> {
  const [bin, line] = LINES[name]
  addPaneDirs(installerDirs(homedir()))
  const before = where(bin)
  const shell = windowsPaneLaunch()
  const pane = spawn(shell.file, windowsPaneArgs(null, [], { relax: shell.relax }), { cols: 120, rows: 30, cwd: homedir(), env: windowsEnv({ ...process.env, PATH: panePath() }) })
  let said = ''
  let at = Date.now()
  let ended = false
  pane.onData((data) => {
    said += data
    at = Date.now()
  })
  pane.onExit(() => (ended = true))
  await wait(4000)
  const from = Date.now()
  pane.write(`${line}\r`)
  let found: string | null = null
  while (Date.now() - from < LINE_MS && !ended) {
    await wait(3000)
    addPaneDirs(await readLoginShellDirs(10_000))
    found = where(bin)
    if (found !== null && found !== before && Date.now() - at > QUIET_MS) break
    if (Date.now() - at > 90_000) break
    // Pi's asks before it starts, and again about Git Bash and PATH: a person says yes.
    if (name === 'pi' && Date.now() - at > 5_000 && /(?:\[Y\/|Choose an action|Choice)[^\n]*\s*\S*\s*[^\n]*$/i.test(plain(said).trimEnd().split('\n').slice(-6).join('\n'))) pane.write('y\r')
  }
  let version = 'did not answer'
  if (found !== null) {
    try {
      const script = /\.(cmd|bat)$/i.test(found)
      version = execFileSync(script ? 'cmd.exe' : found, script ? ['/d', '/c', found, '--version'] : ['--version'], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: panePath() } }).trim().split('\n')[0]
    } catch (error) {
      version = `failed: ${String((error as Error).message).split('\n')[0].slice(0, 160)}`
    }
  }
  const good = found !== null && !ended && !/^(failed|did not)/.test(version)
  console.log(`${good ? 'PASS' : 'FAIL'}  ${name}: ${Math.round((Date.now() - from) / 1000)} s; ${before ? `was at ${before}; ` : ''}${found ?? 'not found'}; ${version}${ended ? '; THE PANE CLOSED' : ''}`)
  console.log(plain(said).split('\n').map((row) => row.trimEnd()).filter((row) => row !== '').slice(-14).map((row) => `      | ${row.slice(0, 150)}`).join('\n'))
  if (!ended) pane.kill()
  return good
}

const asked = process.argv.slice(2).filter((name) => name in LINES)
let failed = 0
for (const name of asked.length > 0 ? asked : Object.keys(LINES)) if (!(await run(name))) failed += 1
process.exit(failed === 0 ? 0 : 1)
