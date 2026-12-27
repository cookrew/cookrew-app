/**
 * A CANVAS AS JSON, KEPT WITH THE CANVAS.
 *
 * GET /api/workspace and /api/state answer the whole canvas, a megabyte on the
 * owner's, and each made it from nothing: every terminal copied to carry its git
 * chip, the whole thing stringified, then hashed for its tag, about 6 ms of the
 * thread every other client waits on, to say what the last answer said.
 *
 * A canvas is replaced, never edited (store.ts · stateOf), so the object is its
 * version: the bytes are kept with it, under what else went into them (the git
 * chips; for /api/state, which panes run). The bytes and the tag are exactly
 * what stringifying again would give, so a tag a phone already holds still
 * matches.
 */
import type { GitInfo, WorkspaceState } from '../shared/model'
import { lightCanvas } from './canvas-light'
import { canvasTag } from './canvas-tag'
import { contentTag } from './http-compress'

export type GitLookup = (dir: string) => Promise<GitInfo>

export type EnrichedState = WorkspaceState & { dirsGit: Record<string, GitInfo> }

/** Bytes ready to send, and their own hash. */
export interface JsonAnswer {
  readonly body: Buffer
  readonly tag: string
}

/** Every folder the canvas shows a git chip for, looked up once each through the cache. */
async function gitOf(state: WorkspaceState, gitInfo: GitLookup): Promise<ReadonlyMap<string, GitInfo>> {
  const dirs = new Set<string>(state.dirs)
  for (const node of state.nodes) if (node.kind === 'terminal') dirs.add(node.cwd)
  return new Map(await Promise.all([...dirs].map(async (dir) => [dir, await gitInfo(dir)] as const)))
}

function enriched(state: WorkspaceState, git: ReadonlyMap<string, GitInfo>): EnrichedState {
  const nodes = state.nodes.map((node) => (node.kind === 'terminal' ? { ...node, git: git.get(node.cwd) ?? null } : node))
  const dirsGit = Object.fromEntries(state.dirs.map((dir) => [dir, git.get(dir) as GitInfo] as const))
  return { ...state, nodes, dirsGit }
}

/**
 * Enrich a workspace state with git info for the phone: every terminal node
 * gains `git` (its cwd's GitInfo) and the payload gains `dirsGit` (per
 * workspace dir).
 */
export async function enrichStateWithGit(state: WorkspaceState, gitInfo: GitLookup): Promise<EnrichedState> {
  return enriched(state, await gitOf(state, gitInfo))
}

const canvases = new WeakMap<WorkspaceState, { key: string; answer: JsonAnswer }>()

/** GET /api/workspace: the enriched canvas. */
export async function canvasAnswer(state: WorkspaceState, gitInfo: GitLookup): Promise<JsonAnswer> {
  const git = await gitOf(state, gitInfo)
  const key = JSON.stringify([...git])
  const held = canvases.get(state)
  if (held?.key === key) return held.answer
  const body = Buffer.from(JSON.stringify(enriched(state, git)))
  const answer = { body, tag: contentTag(body) }
  canvases.set(state, { key, answer })
  return answer
}

const taggedCanvases = new WeakMap<JsonAnswer, Map<string, JsonAnswer>>()

/**
 * The same, with the canvas's tag in it (canvas-tag.ts), for a client that keeps it. `light`: its long
 * notes cut (canvas-light.ts), under the tag of the whole canvas all the same. `seq`: when this canvas
 * was, for a client that lays changes (canvas-changes.ts).
 */
export async function taggedCanvasAnswer(state: WorkspaceState, gitInfo: GitLookup, light = false, seq?: string): Promise<JsonAnswer> {
  const plain = await canvasAnswer(light ? lightCanvas(state) : state, gitInfo)
  const head = `{"tag":${JSON.stringify(canvasTag(state))},${seq === undefined ? '' : `"seq":${JSON.stringify(seq)},`}`
  const kept = taggedCanvases.get(plain) ?? new Map<string, JsonAnswer>()
  taggedCanvases.set(plain, kept)
  const held = kept.get(head)
  if (held) return held
  const body = Buffer.concat([Buffer.from(head), plain.body.subarray(1)])
  const answer = { body, tag: contentTag(body) }
  kept.set(head, answer)
  return answer
}

const nodeLists = new WeakMap<WorkspaceState, { key: string; head: string }>()

export interface LiteState {
  activities: Record<string, unknown>
  voiceEnabled: boolean
}

/**
 * GET /api/state: the canvas with each terminal's `running`, then what moves.
 * Only the last part is made on every call.
 */
export async function liteStateJson(
  state: WorkspaceState,
  gitInfo: GitLookup,
  isRunning: (terminalId: string) => boolean,
  moving: LiteState
): Promise<string> {
  const git = await gitOf(state, gitInfo)
  const running = new Set(state.nodes.flatMap((node) => (node.kind === 'terminal' && isRunning(node.id) ? [node.id] : [])))
  const key = JSON.stringify([[...git], [...running]])
  const held = nodeLists.get(state)
  const head = held?.key === key ? held.head : liteHead(enriched(state, git), running)
  if (held?.key !== key) nodeLists.set(state, { key, head })
  return `${head},${JSON.stringify(moving).slice(1)}`
}

/** `{"workspace":…,"nodes":…,"dirsGit":…` with no closing brace: the moving fields follow it. */
function liteHead(canvas: EnrichedState, running: ReadonlySet<string>): string {
  const nodes = canvas.nodes.map((node) => (node.kind === 'terminal' ? { ...node, running: running.has(node.id) } : node))
  return JSON.stringify({ workspace: canvas.name, nodes, dirsGit: canvas.dirsGit }).slice(0, -1)
}
