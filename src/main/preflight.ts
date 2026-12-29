import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import path from 'node:path'
import { UNKNOWN_FACTS, type ToolFacts, type ToolState } from '../shared/preflight'
import { HARNESS_IDS, type HarnessId } from '../shared/harness-catalog'
import { programFiles } from './program-files'
import { HarnessScan, onPath } from './route/setup'
import { windowsPowerShell } from './windows-panes'
import { bypassConsentState } from './claude-consent'

/**
 * WHAT THIS MACHINE HAS (first run, the tool check).
 *
 * Every check stands alone and a check that throws reads "unknown", so one bad
 * answer costs one row and never the screen. A tool is found by its FILE: no
 * tool is started here. Running `herdr` from a pane can stop the app's own
 * server, and a check has no business waking anything.
 *
 * THE PATH IS THE ONE PANES GET (pane-path.ts), in every build. What the login
 * shell knows (nvm and friends live only there) is read once per check, bounded
 * since an rc file may do anything, and handed over FIRST: the check then looks
 * only where a pane would. Found means the agent can start, not that some shell
 * somewhere could find it.
 */

const PROBE_BUDGET_MS = 8_000
const SHELL_BUDGET_MS = 3_000
const PATH_MARK = '__COOKREW_PATH__'
/** The marked line is the shell's last: the end of what it said is enough, whatever its start files print. */
const SHELL_TAIL_CHARS = 64 * 1024

export interface AgentFact {
  id: string
  installed: boolean
  signedIn: boolean | null
}

export interface ProbeDeps {
  home: string
  /** What a pane gets, read after `adoptDirs`. */
  panePath: () => string
  /** Give panes the dirs the login shell had. */
  adoptDirs: (dirs: readonly string[]) => void
  platform: string
  exists: (file: string) => boolean
  /** Claude Code and Codex, as the route panel reads them. */
  agents: (pathEnv: string) => Promise<readonly AgentFact[]>
  chrome: () => boolean
  magpie: () => boolean
  /** The backend hosting terminals now. */
  host: () => string | null
  shellDirs: () => Promise<readonly string[]>
  /** The tools the person's own endpoint runs on, if they saved one. */
  endpointTools?: () => readonly string[]
  /** The processor: names the release to fetch. */
  arch?: string
  /** What panes inherit: a key here is a sign-in. */
  env?: Readonly<Record<string, string | undefined>>
  /** Claude's bypass-permissions notice, as the user settings hold it (claude-consent.ts). */
  claudeConsent?: () => 'accepted' | 'not-yet' | 'unreadable'
}

/** The directories on the marked line of the login shell's output. */
export function loginShellDirs(output: string): string[] {
  const line = output.split('\n').find((l) => l.startsWith(PATH_MARK))
  return line ? line.slice(PATH_MARK.length).split(path.delimiter).filter((dir) => dir !== '') : []
}

/**
 * What Windows keeps as PATH now, the person's and the computer's: an installer writes
 * it there, and this process has what it was when Cookrew started. In UTF-8, for a user
 * name in any alphabet.
 */
const WINDOWS_PATH_SCRIPT = `[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; '${PATH_MARK}' + [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine')`

/**
 * What a shell says, asked in a session of its own. An interactive shell takes the
 * terminal it finds: asked by a program that ran as a background job of a terminal, zsh
 * made itself that terminal's foreground, and the terminal's own shell read end-of-file
 * and left, the job with it (a pseudo terminal, 2026-12-29; bash did not). In a session
 * of its own it finds none. `execFile` does not pass `detached` on, hence `spawn`. At the
 * budget the whole group ends: what a start file left running would hold the pipe open.
 */
function shellSays(shell: string, args: readonly string[], budgetMs: number): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(shell, args, { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    let tail = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      tail = (tail + chunk).slice(-SHELL_TAIL_CHARS)
    })
    const budget = setTimeout(() => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
      } catch {
        // It ended by itself in this very moment.
      }
      child.stdout.destroy()
      resolve(tail)
    }, budgetMs)
    const done = (): void => {
      clearTimeout(budget)
      resolve(tail)
    }
    child.on('error', done)
    child.on('close', done)
  })
}

/** The login shell's PATH. `shell` is the person's own, unless a test brings one. */
export function readLoginShellDirs(timeoutMs = SHELL_BUDGET_MS, shell?: string): Promise<string[]> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_PATH_SCRIPT]
      execFile(windowsPowerShell(process.env), args, { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (_error, stdout) => resolve(loginShellDirs(String(stdout ?? '').replace(/\r/g, ''))))
      return
    }
    const asked = shell ?? userInfo().shell ?? process.env.SHELL
    if (!asked) return resolve([])
    resolve(shellSays(asked, ['-ilc', `printf '\\n${PATH_MARK}%s\\n' "$PATH"`], timeoutMs).then(loginShellDirs))
  })
}

function check(found: () => boolean): ToolState {
  try {
    return found() ? 'found' : 'missing'
  } catch {
    return 'unknown'
  }
}

/** What the agent scan says of one tool; a failed scan says unknown of both. */
function agentState(agents: readonly AgentFact[] | null, id: string): { state: ToolState; signedIn: boolean | null } {
  if (agents === null) return { state: 'unknown', signedIn: null }
  const agent = agents.find((a) => a.id === id)
  return agent?.installed ? { state: 'found', signedIn: agent.signedIn } : { state: 'missing', signedIn: null }
}

/** A key a pane will inherit signs the agent in, whatever the login files say. */
function signedIn(fact: boolean | null, env: ProbeDeps['env'], keys: readonly string[]): boolean | null {
  return fact === false && keys.some((key) => Boolean(env?.[key])) ? true : fact
}

/** Keys a pane inherits that sign each harness in, whatever its login files say. */
const SIGN_IN_ENV: Readonly<Record<HarnessId, readonly string[]>> = {
  claude: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'],
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  opencode: [],
  pi: [],
  // GEMINI_API_KEY signs agy in only with modelProvider=gemini set; its own sign-in is a Google account.
  agy: [],
  // WINDSURF_API_KEY signs in only `devin acp`, not the terminal agent a card runs.
  devin: [],
  dsh: ['DEEPSEEK_API_KEY'],
  alma: []
}

async function factsNow(deps: ProbeDeps): Promise<ToolFacts> {
  deps.adoptDirs(await deps.shellDirs().catch(() => [] as readonly string[]))
  const pathEnv = deps.panePath()
  const agents = await deps.agents(pathEnv).catch(() => null)
  const states = Object.fromEntries(HARNESS_IDS.map((id) => [id, agentState(agents, id)])) as Record<HarnessId, ReturnType<typeof agentState>>
  const { claude, codex } = states
  const bin = (name: string): ToolState => {
    const onThisPath = (): boolean => pathEnv.split(path.delimiter).some((dir) => programFiles(name, deps.platform).some((file) => deps.exists(path.join(dir, file))))
    return check(onThisPath)
  }
  const ollama = check(() => bin('ollama') === 'found' || deps.exists('/Applications/Ollama.app'))
  let host: string | null = null
  try {
    host = deps.host()
  } catch {
    host = null
  }
  const harnessStates = Object.fromEntries(HARNESS_IDS.map((id) => [id, states[id].state])) as Record<HarnessId, ToolState>
  return {
    ...harnessStates,
    claudeSignedIn: signedIn(claude.signedIn, deps.env, SIGN_IN_ENV.claude),
    codexSignedIn: signedIn(codex.signedIn, deps.env, SIGN_IN_ENV.codex),
    devinSignedIn: signedIn(states.devin.signedIn, deps.env, SIGN_IN_ENV.devin),
    herdr: bin('herdr'),
    tmux: bin('tmux'),
    chrome: check(deps.chrome),
    magpie: check(deps.magpie),
    ollama,
    brew: bin('brew'),
    npm: bin('npm'),
    host,
    platform: deps.platform,
    arch: deps.arch ?? 'unknown',
    endpointTools: deps.endpointTools?.() ?? [],
    claudeConsent: claude.state === 'found' ? consentNow(deps) : null,
    ...(deps.platform === 'linux' ? { xdotool: bin('xdotool') } : {})
  }
}

function consentNow(deps: ProbeDeps): 'accepted' | 'not-yet' | 'unreadable' | null {
  try {
    return deps.claudeConsent?.() ?? null
  } catch {
    return null
  }
}

/** Never rejects: past its budget the whole answer is unknown, which blocks nobody. */
export function probeTools(deps: ProbeDeps, budgetMs = PROBE_BUDGET_MS): Promise<ToolFacts> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(UNKNOWN_FACTS), budgetMs)
    void factsNow(deps)
      .then(resolve, () => resolve(UNKNOWN_FACTS))
      .finally(() => clearTimeout(timer))
  })
}

/** The real machine's checks; `chrome`, `magpie` and `host` come from what owns them. */
export function machineProbe(deps: Pick<ProbeDeps, 'chrome' | 'magpie' | 'host' | 'adoptDirs' | 'panePath' | 'endpointTools'>): ProbeDeps {
  const home = homedir()
  return {
    home,
    platform: process.platform,
    arch: process.arch,
    env: process.env,
    exists: existsSync,
    claudeConsent: () => bypassConsentState(path.join(home, '.claude', 'settings.json')),
    agents: (pathEnv) => {
      const scan = new HarnessScan({ home, pathEnv, dockCommands: () => [], harnessOfCommand: () => null, installed: (bin) => onPath(bin, pathEnv) })
      return scan.rowsSettled().finally(() => scan.dispose())
    },
    shellDirs: () => readLoginShellDirs(),
    ...deps
  }
}
