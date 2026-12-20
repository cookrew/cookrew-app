import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { LiveValues } from '../shared/launch-settings'
import { BOOT_FILE, BOOT_JOIN_CODE, BOOT_STATE, parseBootFile, parseBootState, type SandboxBootFile, type SandboxBootState, type SandboxStep } from '../shared/sandbox'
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
 *   4. the workspace, in its folder (made, or found by name)
 *   5. the agent, unless one of that name is there already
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
 * after `ready` does nothing at all.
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
  /**
   * Make the seed workspace the boot's own: renamed, `dir` its one (trusted)
   * folder, the cards this app put on it at start kept. False, nothing changed,
   * when it cannot be taken.
   */
  adoptSeed?(workspaceId: string, name: string, dir: string): boolean
  cards(workspaceId: string): readonly { id: string; name: string }[]
  createCard(input: { preset: string; name: string; cwd: string; prompt?: string }): { id: string }
  /**
   * Start a card's agent now. A saved card starts when someone views it, and a
   * sandbox has no viewer: its Conductor never ran, and @Conductor went unanswered.
   */
  wake?(cardId: string): void
  sleep(ms: number): Promise<void>
  now(): number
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
  const until = deps.now() + CONNECT_FOR_MS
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
async function modelStep(deps: SandboxBootDeps, model: string | null, providerId: string, preset: string): Promise<void> {
  const until = deps.now() + MODEL_FOR_MS
  for (;;) {
    const catalog = await deps.models().catch((): readonly string[] => [])
    const named = model === null ? hostModelFor(preset, providerId, catalog) : catalogModel(model, providerId, catalog)
    if (named !== null) return deps.setDefaultModel(named)
    if (deps.now() + MODEL_EVERY_MS > until) break
    await deps.sleep(MODEL_EVERY_MS)
  }
  console.error(`[cookrew] sandbox boot: ${model === null ? 'no model of the host' : `the model ${model}`} showed in the catalog; new cards keep their own`)
}

/** ONE WORKSPACE, THE USER'S (owner 2026-12-18): "anvztor's workspace"; the boot file's name when no account shows. */
export function workspaceNameFor(boot: SandboxBootFile, username: string | null): string {
  const user = username?.trim()
  return user ? `${user}'s workspace` : boot.workspace.name
}

function workspaceStep(deps: SandboxBootDeps, boot: SandboxBootFile): string {
  deps.files.mkdirp(boot.workspace.dir)
  const name = workspaceNameFor(boot, deps.username?.() ?? null)
  const found = deps.workspaces().find((w) => w.name === name || w.name === boot.workspace.name)
  if (found) {
    deps.focus(found.id)
    return found.id
  }
  // ONE WORKSPACE ON A NEW SANDBOX (owner 2026-12-02). A Cookrew that starts on
  // an empty home has already seeded "My Workspace" (store.ts · migrateOrSeed)
  // by the time the boot runs; making a second beside it left the sandbox
  // with two, one empty. The boot's workspace IS that seed: it takes it over,
  // its name and folder, and the agent lands there. 12-18: the seed is never
  // empty by then (Conductor, TODO, the pinned apps are put on it at start),
  // so it is taken with them, prompt or none.
  const seed = deps.workspaces()
  if (seed.length === 1 && deps.adoptSeed) {
    const taken = deps.adoptSeed(seed[0].id, name, boot.workspace.dir)
    if (taken) {
      deps.focus(seed[0].id)
      return seed[0].id
    }
  }
  return deps.createWorkspace(name, boot.workspace.dir).id
}

function agentStep(deps: SandboxBootDeps, boot: SandboxBootFile, workspaceId: string): string | null {
  const agent = boot.agent
  if (!agent) return null
  const found = deps.cards(workspaceId).find((card) => card.name === agent.name)
  if (found) return found.id
  return deps.createCard({ preset: agent.preset, name: agent.name, cwd: boot.workspace.dir, ...(agent.firstTask ? { prompt: agent.firstTask } : {}) }).id
}

/** Run the boot once. Never throws: what went wrong is in state.json and in the answer. */
export async function runSandboxBoot(deps: SandboxBootDeps): Promise<BootOutcome> {
  const prior = deps.files.readState()
  if (prior?.step === 'ready') return { step: 'ready' }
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
  try {
    mark('joined', { deviceId: await joinStep(deps, boot) })
    liveStep(deps, boot.cloud !== undefined)
    if (boot.cloud) {
      // Hosted by another account: its Magpie is not this sandbox's to use; Cookrew Cloud's models are.
      await modelStep(deps, await officialStep(deps, boot.cloud), MODELS_PROVIDER_ID, boot.agent?.preset ?? '')
    } else {
      const providerId = await connectStep(deps, boot)
      // The host's choice, or one of its own picked here: an agent card with no model is not routed at all.
      if (boot.model || boot.agent) await modelStep(deps, boot.model || null, providerId, boot.agent?.preset ?? '')
    }
    mark('magpie')
    mark('workspace', { workspaceId: workspaceStep(deps, boot) })
    const cardId = agentStep(deps, boot, progress.workspaceId ?? '')
    if (cardId !== null) mark('agent', { cardId })
    for (const card of deps.cards(progress.workspaceId ?? '')) deps.wake?.(card.id)
    mark('ready')
    return { step: 'ready' }
  } catch (error) {
    const said = error instanceof BootFailure ? error.message : `The sandbox could not finish setting up: ${(error instanceof Error ? error.message : 'an unknown error').replace(/[.\s]+$/, '')}.`
    mark('failed', { error: said })
    console.error(`[cookrew] sandbox boot failed: ${said}`)
    return { step: 'failed', error: said }
  }
}
