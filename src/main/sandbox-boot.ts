import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { LiveValues } from '../shared/launch-settings'
import { BOOT_FILE, BOOT_JOIN_CODE, BOOT_STATE, SANDBOX_WORKSPACE_DIR, parseBootFile, parseBootState, type BootTook, type SandboxBootFile, type SandboxBootState, type SandboxStep } from '../shared/sandbox'
import { MODELS_PROVIDER_ID, OFFICIAL_MODELS, type HostedMark } from '../shared/cloud'
import { writeFileAtomic } from './atomic-file'

/**
 * THE COOKREW INSIDE A SANDBOX SETS ITSELF UP (2026-11-29). The host left a
 * boot directory (shared/sandbox.ts) and the template started this app with
 * COOKREW_SANDBOX_BOOT naming it. In order, each step idempotent:
 *
 *   1. join the owner's account with the code, and delete the code whatever happens
 *   2. Magpie and Magpie remote on (live launch values)
 *   3. use the host's Magpie (magpieRemote.connect), retried for ~2 min: its door
 *      may not answer at once; then the model, once the catalog shows it
 *   4. the workspace, in its folder: the store's seed already (sandboxSeedOf), found by name
 *   5. its one agent (the boot's, else the default orch), unless it is there already
 *
 * A COOKREW CLOUD SANDBOX (boot.json `cloud`, shared/cloud.ts) is hosted by a
 * provider of ANOTHER account: step 3 never asks the host's Magpie. Magpie is
 * switched on (not Magpie remote), the sandbox takes official models with its
 * own session (POST /v2/me/official-models, main/cloud/models.ts), and the
 * default model is `cookrew/<OFFICIAL_MODELS[0]>`. The step is still called
 * `magpie`: for a cloud sandbox it means official models are ready.
 *
 * state.json says how far it got after every step, written atomically; a
 * sentence for a person on failure, never the code or any token. A restart
 * after `ready` sets nothing up again: it only starts the workspace's agents.
 */

export const SANDBOX_BOOT_VAR = 'COOKREW_SANDBOX_BOOT'
/** How long the host's Magpie is asked for before the boot says it failed. */
export const CONNECT_FOR_MS = 120_000
/** The waits between asks: doubling from 2 s, never over 20 s. */
const CONNECT_FIRST_MS = 2_000
const CONNECT_MOST_MS = 20_000
/** How long the catalog is watched for the model the host named. */
const MODEL_FOR_MS = 60_000
const MODEL_EVERY_MS = 3_000
/**
 * A CLOUD ORDER'S BOOT FITS ITS DEADLINE (shared/cloud.ts · SANDBOX_SETUP_FOR_MS,
 * 50 s from the order taken, a cold microVM up to ~26 s of it). Its official
 * models are asked for at most this long, so a registry that does not answer is
 * said in the sandbox's own words before the deadline speaks; the model is
 * watched for at most CLOUD_MODEL_FOR_MS, a second apart (the two ready orders
 * of 2026-12-20 booted whole in ~6.5 s). Self-hosted sandboxes keep the minutes
 * above: no order's deadline is theirs.
 */
export const OFFICIAL_FOR_MS = 15_000
const CLOUD_MODEL_FOR_MS = 8_000
const CLOUD_MODEL_EVERY_MS = 1_000

export type JoinAnswer = { ok: true } | { ok: false; why: string }
export type ConnectResult = { readonly ok: true; readonly providerId: string } | { readonly ok: false; readonly why: string }
export type OfficialModelsResult = { readonly ok: true; readonly models: readonly string[] } | { readonly ok: false; readonly why: string }
export type HostedMarkResult = { readonly ok: true; readonly mark: HostedMark | null } | { readonly ok: false; readonly why: string }

export const BOOT_WORDS = {
  notHosted: 'This sandbox’s account does not show it as the cloud sandbox it was made for. It set nothing up.'
} as const

export interface BootDir {
  readBoot(): unknown
  /** The code's line; null when there is none. */
  readCode(): string | null
  dropCode(): void
  readState(): SandboxBootState | null
  writeState(state: SandboxBootState): void
  mkdirp(dir: string): void
}

export interface SandboxBootDeps {
  readonly files: BootDir
  /** This sandbox's account device id; null when signed out. */
  deviceId(): string | null
  /** The account it joined; its workspace is named after it. */
  username?(): string | null
  join(input: { code: string; name: string }): Promise<JoinAnswer>
  live(): LiveValues | null
  setLive(values: LiveValues): boolean
  connect(peer: string, name: string): Promise<ConnectResult>
  /** Official models on this sandbox's own session, its Magpie given the pass (cloud sandboxes only); absent where this app has none. */
  officialModels?(): Promise<OfficialModelsResult>
  /** This device's own row at the registry (GET /v2/me): its sandbox mark's hostedBy, null when it has none. */
  hostedMark?(): Promise<HostedMarkResult>
  /** The catalog's model ids, asked afresh. */
  models(): Promise<readonly string[]>
  setDefaultModel(model: string): void
  workspaces(): readonly { id: string; name: string }[]
  /** The UI's own path: the folder is checked and trusted for Claude (index.ts · createWorkspace). */
  createWorkspace(name: string, dir: string): { id: string }
  focus(workspaceId: string): void
  /** The workspace menu's rename: the seed, born before the join, under the account's name once it shows. */
  renameWorkspace?(workspaceId: string, name: string): void
  cards(workspaceId: string): readonly { id: string; name: string }[]
  /** `orch`: the workspace's one agent leads it, as the desktop's seeded Conductor does. */
  createCard(input: { preset: string; name: string; cwd: string; prompt?: string; orch?: boolean }): { id: string }
  /** The agent a boot that names none puts on its workspace (the desktop's default orch, seed-conductor.ts); absent, none. */
  defaultAgent?(): { preset: string; name: string } | null
  /**
   * Start a card's agent now. A saved card starts when someone views it, and a
   * sandbox has no viewer: its Conductor never ran, and @Conductor went unanswered.
   */
  wake?(cardId: string): void
  sleep(ms: number): Promise<void>
  now(): number
  /** When this app's process started: the boot's `took.start` counts from it; absent, none is written. */
  readonly startedAt?: number
}

export type BootOutcome = { step: SandboxStep; error?: string }

/** The boot directory on this machine's disk. */
export function fsBootDir(dir: string): BootDir {
  const at = (file: string): string => path.join(dir, file)
  const read = (file: string): string | null => {
    try {
      return readFileSync(at(file), 'utf8')
    } catch {
      return null
    }
  }
  return {
    readBoot: () => {
      const text = read(BOOT_FILE)
      if (text === null) return null
      try {
        return JSON.parse(text) as unknown
      } catch {
        return null
      }
    },
    readCode: () => read(BOOT_JOIN_CODE)?.trim() || null,
    dropCode: () => rmSync(at(BOOT_JOIN_CODE), { force: true }),
    readState: () => {
      const text = read(BOOT_STATE)
      try {
        return text === null ? null : parseBootState(JSON.parse(text))
      } catch {
        return null
      }
    },
    writeState: (state) => writeFileAtomic(at(BOOT_STATE), `${JSON.stringify(state)}\n`),
    mkdirp: (folder) => void mkdirSync(folder, { recursive: true })
  }
}

/** A step that could not be taken, said to the person who reads state.json. */
class BootFailure extends Error {}

/** The model as the catalog names it: as given, or behind the host's provider id. */
export function catalogModel(model: string, providerId: string, catalog: readonly string[]): string | null {
  if (catalog.includes(model)) return model
  const behind = `${providerId}/${model}`
  return catalog.includes(behind) ? behind : null
}

/**
 * A MODEL WHEN THE HOST NAMED NONE (found on Solis 2026-11-29: a host with no
 * route default sent no model, and the Claude card booted unrouted, "Not
 * logged in"). One of the host's own, for the card's harness: a Claude card
 * takes the host's Sonnet, else its Haiku, else its first Claude model. Only
 * models behind the host's provider id: nothing else is this host's to spend.
 */
export function hostModelFor(preset: string, providerId: string, catalog: readonly string[]): string | null {
  const own = catalog.filter((id) => id.startsWith(`${providerId}/`))
  if (!/claude/i.test(preset)) return own[0] ?? null
  const claude = own.filter((id) => /\/claude-/.test(id))
  return claude.find((id) => /claude-sonnet/.test(id)) ?? claude.find((id) => /claude-haiku/.test(id)) ?? claude[0] ?? null
}

async function joinStep(deps: SandboxBootDeps, boot: SandboxBootFile): Promise<string> {
  const held = deps.deviceId()
  if (held !== null) {
    // Signed in already (a restart after the join): a code left behind is no use to anyone.
    deps.files.dropCode()
    return held
  }
  const code = deps.files.readCode()
  if (code === null) throw new BootFailure('This sandbox has no join code left and is not signed in. Remove it and make a new one.')
  let joined: JoinAnswer
  try {
    joined = await deps.join({ code, name: boot.name })
  } finally {
    // Spent at the registry whatever it answered: it is never tried twice.
    deps.files.dropCode()
  }
  if (!joined.ok) throw new BootFailure(`The sandbox could not join your account: ${joined.why}`)
  const deviceId = deps.deviceId()
  if (deviceId === null) throw new BootFailure('The sandbox joined your account but holds no device afterwards.')
  return deviceId
}

function liveStep(deps: SandboxBootDeps, cloud: boolean): void {
  const live = deps.live()
  // A cloud sandbox serves its Magpie to nobody: it needs Magpie, not Magpie remote.
  const wanted = { magpie: true, magpieRemote: cloud ? live?.magpieRemote === true : true }
  if (live?.magpie === true && live.magpieRemote === wanted.magpieRemote) return
  if (!deps.setLive(wanted)) throw new BootFailure('Magpie could not be switched on in this sandbox.')
}

/** Official models on this sandbox's own session, asked again as the host's Magpie is: the registry may be slow at first. */
async function officialStep(deps: SandboxBootDeps, cloud: NonNullable<SandboxBootFile['cloud']>): Promise<string> {
  const ask = deps.officialModels
  const marked = deps.hostedMark
  if (!marked) throw new BootFailure(BOOT_WORDS.notHosted)
  if (!ask) throw new BootFailure('This sandbox’s Cookrew cannot use Cookrew Cloud models. Update the template.')
  const until = deps.now() + OFFICIAL_FOR_MS
  let wait = CONNECT_FIRST_MS
  let why = 'it did not answer.'
  for (;;) {
    // Its account must show it as the order's sandbox, hosted by that account, before any pass is minted.
    const own = await marked().catch((error: unknown): HostedMarkResult => ({ ok: false, why: error instanceof Error ? error.message : 'it did not answer.' }))
    if (own.ok && (own.mark === null || own.mark.account !== cloud.account || own.mark.orderId !== cloud.orderId)) throw new BootFailure(BOOT_WORDS.notHosted)
    const answer = !own.ok ? own : await ask().catch((error: unknown): OfficialModelsResult => ({ ok: false, why: error instanceof Error ? error.message : 'it did not answer.' }))
    if (answer.ok) return answer.models.includes(OFFICIAL_MODELS[0]) ? OFFICIAL_MODELS[0] : (answer.models[0] ?? OFFICIAL_MODELS[0])
    why = answer.why
    if (deps.now() + wait > until) break
    await deps.sleep(wait)
    wait = Math.min(wait * 2, CONNECT_MOST_MS)
  }
  throw new BootFailure(`Could not use Cookrew Cloud models: ${why}`)
}

async function connectStep(deps: SandboxBootDeps, boot: SandboxBootFile): Promise<string> {
  const until = deps.now() + CONNECT_FOR_MS
  let wait = CONNECT_FIRST_MS
  let why = 'it did not answer.'
  for (;;) {
    const answer = await deps.connect(boot.host.deviceId, boot.host.name).catch((error: unknown): ConnectResult => ({ ok: false, why: error instanceof Error ? error.message : 'it did not answer.' }))
    if (answer.ok) return answer.providerId
    why = answer.why
    if (deps.now() + wait > until) break
    await deps.sleep(wait)
    wait = Math.min(wait * 2, CONNECT_MOST_MS)
  }
  throw new BootFailure(`Could not use ${boot.host.name}’s Magpie: ${why}`)
}

/** The model, once the catalog shows it. Not there in time: new cards stay as they are, and the boot goes on. */
async function modelStep(deps: SandboxBootDeps, model: string | null, providerId: string, preset: string, cloud = false): Promise<void> {
  const every = cloud ? CLOUD_MODEL_EVERY_MS : MODEL_EVERY_MS
  const until = deps.now() + (cloud ? CLOUD_MODEL_FOR_MS : MODEL_FOR_MS)
  for (;;) {
    const catalog = await deps.models().catch((): readonly string[] => [])
    const named = model === null ? hostModelFor(preset, providerId, catalog) : catalogModel(model, providerId, catalog)
    if (named !== null) return deps.setDefaultModel(named)
    if (deps.now() + every > until) break
    await deps.sleep(every)
  }
  console.error(`[cookrew] sandbox boot: ${model === null ? 'no model of the host' : `the model ${model}`} showed in the catalog; new cards keep their own`)
}

/** ONE WORKSPACE, THE USER'S (owner 2026-12-18): "anvztor's workspace"; the boot file's name when no account shows. */
export function workspaceNameFor(boot: SandboxBootFile, username: string | null): string {
  const user = username?.trim()
  return user ? `${user}'s workspace` : boot.workspace.name
}

/**
 * THE SANDBOX'S FIRST WORKSPACE, BORN RIGHT (owner 2026-12-20: "no strange
 * clean-a-folder step when a sandbox is made"). The store seeds its first
 * workspace before the boot runs (store.ts · migrateOrSeed); on a sandbox it is
 * seeded HERE: the boot's name and the boot's folder, its one folder. Nothing
 * is taken over, renamed into place, added or removed afterwards, and the home
 * folder (which Claude is never trusted in unasked) is no workspace's.
 *
 * The template writes boot.json before it starts this app (sandbox/template/
 * start.sh), so it is there to read. Unreadable: the boot fails on it anyway,
 * and the seed is still the template's workspace folder, never home.
 */
export function sandboxSeedOf(files: Pick<BootDir, 'readBoot'>): { name: string; dir: string } {
  const boot = parseBootFile(files.readBoot())
  if (boot === null || !path.posix.isAbsolute(boot.workspace.dir)) return { name: 'Workspace', dir: SANDBOX_WORKSPACE_DIR }
  return { name: boot.workspace.name, dir: boot.workspace.dir }
}

function workspaceStep(deps: SandboxBootDeps, boot: SandboxBootFile): string {
  deps.files.mkdirp(boot.workspace.dir)
  const name = workspaceNameFor(boot, deps.username?.() ?? null)
  // ONE WORKSPACE ON A NEW SANDBOX (owner 2026-12-02, 12-18, 12-20): the seed is
  // the boot's own already (sandboxSeedOf). Born before the join, it carries the
  // boot file's name: the account's ("anvztor's workspace") is given it now.
  const found = deps.workspaces().find((w) => w.name === name) ?? deps.workspaces().find((w) => w.name === boot.workspace.name)
  if (found) {
    if (found.name !== name) deps.renameWorkspace?.(found.id, name)
    deps.focus(found.id)
    return found.id
  }
  return deps.createWorkspace(name, boot.workspace.dir).id
}

/**
 * ONE AGENT (owner 2026-12-20: "no need for two agents on a new sandbox"). The
 * boot's agent, or, when it names none, the desktop's default orch: either way
 * in the workspace's own folder, which its card trusts at spawn (claude-card-
 * prep.ts · prepare), and leading the workspace. A rerun finds it by name; a
 * boot with no agent of its own keeps whatever card is there already.
 */
function agentStep(deps: SandboxBootDeps, boot: SandboxBootFile, workspaceId: string): string | null {
  const cards = deps.cards(workspaceId)
  const agent = boot.agent ?? deps.defaultAgent?.() ?? null
  if (!agent) return null
  const found = cards.find((card) => card.name === agent.name) ?? (boot.agent ? undefined : cards[0])
  if (found) return found.id
  const firstTask = boot.agent?.firstTask
  return deps.createCard({ preset: agent.preset, name: agent.name, cwd: boot.workspace.dir, orch: true, ...(firstTask ? { prompt: firstTask } : {}) }).id
}

/** Every agent of the sandbox's workspace, started. Never throws: a card that will not start is not the boot's failure. */
function wakeAll(deps: SandboxBootDeps, workspaceId: string | undefined): void {
  if (!workspaceId || !deps.wake) return
  try {
    for (const card of deps.cards(workspaceId)) deps.wake(card.id)
  } catch (error) {
    console.error('[cookrew] sandbox boot: the agents could not be started:', error instanceof Error ? error.message : 'unknown')
  }
}

/** Run the boot once. Never throws: what went wrong is in state.json and in the answer. */
export async function runSandboxBoot(deps: SandboxBootDeps): Promise<BootOutcome> {
  const prior = deps.files.readState()
  if (prior?.step === 'ready') {
    // The app started again on a sandbox that is set up: nobody views it, so its agents are started here too.
    wakeAll(deps, prior.workspaceId)
    return { step: 'ready' }
  }
  let progress: Omit<SandboxBootState, 'step' | 'at'> = {}
  const mark = (step: SandboxStep, more: Omit<SandboxBootState, 'step' | 'at'> = {}): void => {
    progress = { ...progress, ...more }
    try {
      deps.files.writeState({ step, ...progress, at: deps.now() })
    } catch (error) {
      console.error('[cookrew] sandbox boot: state.json could not be written:', error instanceof Error ? error.message : 'unknown')
    }
  }
  const boot = parseBootFile(deps.files.readBoot())
  if (boot === null) {
    deps.files.dropCode()
    mark('failed', { error: 'The sandbox’s boot file is missing or unreadable.' })
    return { step: 'failed', error: 'The sandbox’s boot file is missing or unreadable.' }
  }
  // Each step's time, written with the step (state.json `took`): what makes an open slow is read by step.
  const took: Record<string, number> = {}
  let stepAt = deps.now()
  if (deps.startedAt !== undefined) took.start = Math.max(0, stepAt - deps.startedAt)
  const timed = (step: string): { took: BootTook } => {
    const at = deps.now()
    took[step] = at - stepAt
    stepAt = at
    return { took: { ...took } as BootTook }
  }
  try {
    const deviceId = await joinStep(deps, boot)
    mark('joined', { deviceId, ...timed('join') })
    liveStep(deps, boot.cloud !== undefined)
    if (boot.cloud) {
      // Hosted by another account: its Magpie is not this sandbox's to use; Cookrew Cloud's models are.
      await modelStep(deps, await officialStep(deps, boot.cloud), MODELS_PROVIDER_ID, boot.agent?.preset ?? '', true)
    } else {
      const providerId = await connectStep(deps, boot)
      // The host's choice, or one of its own picked here: an agent card with no model is not routed at all.
      if (boot.model || boot.agent) await modelStep(deps, boot.model || null, providerId, boot.agent?.preset ?? '')
    }
    mark('magpie', timed('models'))
    const workspaceId = workspaceStep(deps, boot)
    mark('workspace', { workspaceId, ...timed('workspace') })
    const cardId = agentStep(deps, boot, progress.workspaceId ?? '')
    const agentTook = timed('agent')
    if (cardId !== null) mark('agent', { cardId, ...agentTook })
    else progress = { ...progress, ...agentTook }
    wakeAll(deps, progress.workspaceId)
    mark('ready')
    return { step: 'ready' }
  } catch (error) {
    const said = error instanceof BootFailure ? error.message : `The sandbox could not finish setting up: ${(error instanceof Error ? error.message : 'an unknown error').replace(/[.\s]+$/, '')}.`
    mark('failed', { error: said })
    console.error(`[cookrew] sandbox boot failed: ${said}`)
    return { step: 'failed', error: said }
  }
}
