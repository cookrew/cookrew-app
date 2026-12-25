// Endpoint restore executor — rewind a live teammate IN PLACE to any checkpoint
// and undo that rewind. Keeps the original session file untouched.

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { CanvasNode, RestoreResult, TerminalNodeData } from '../shared/model'
import { restorePointIndex } from '../shared/model'
import { buildForkedSessionLinesAtUuid } from '../shared/claude-fork'
import { harnessFor } from './harness'
import { lacksBecause } from './harness-features'
import { planCheckpointRestore, pushRestorePoint } from './restore-plan'
import { withSessionLineage } from './session-lineage'
import { claudeSessionFile, isSessionUuid, locateClaudeSessionFile } from './claude-fork'
import { readFileLines } from './file-lines'

export interface RestoreExecutorDeps {
  store: {
    nodeAcrossWorkspaces(id: string): { node: CanvasNode; workspaceId: string } | undefined
    updateNodeUnsafe(id: string, patch: Partial<CanvasNode>): CanvasNode | undefined
  }
  ptys: {
    killAndWait(terminalId: string, timeoutMs?: number): Promise<void>
  }
  traces: {
    checkpointRefs(
      terminalId: string,
      options?: { includeLineage?: boolean }
    ): Promise<{ index: number; id: string; sessionId?: string }[]>
  }
  spawnTracked: (
    node: Pick<TerminalNodeData, 'id' | 'command' | 'cwd' | 'claudeSessionId' | 'codexSessionRef' | 'opencodeSessionId'>
  ) => boolean | void
  /** Why this card could not boot again, asked before a kill that would need it to. */
  cannotStart?: (node: TerminalNodeData) => string | null
  /**
   * Live turn phase for a terminal ('idle' | 'thinking' | 'waiting' |
   * 'replied'), null when untracked. Restore/undo KILL the CLI — doing that
   * while it is mid-turn (thinking/waiting) can tear the session JSONL as it
   * is being written, so both paths refuse unless the agent is quiet.
   */
  phaseOf?: (id: string) => string | null
  /**
   * Is a dispatch armed against this terminal (Sol r4 P1)? phaseOf sees only
   * the ATTACHED tracker — a detached/background agent mid-dispatch reads as
   * null there while pendingDispatch says work is in flight, and restore/undo
   * would kill the CLI and fork the session file out from under a live
   * commercial reservation. Wired by the conductor to
   * TurnTracker.hasArmedDispatch; consulted at BOTH guard points (the entry
   * check and the pre-kill re-check). Absent = cannot say (legacy wiring).
   */
  hasArmedDispatch?: (id: string) => boolean
  /**
   * Is an OBSERVED turn open here whose finality has not been observed
   * (Sol r4 P1)? Covers the detached human turn the attached phase cannot
   * see. Wired by the conductor to TurnTracker.hasOpenTurnFact; consulted at
   * both guard points alongside hasArmedDispatch.
   */
  hasOpenWork?: (id: string) => boolean
  /** Override for tests; defaults to ~/.claude/projects. */
  projectsDir?: string
}

/**
 * @deprecated the in-place rewind behind ⟲ REWIND was retired from the checkpoint rail by the owner on 2026-11-03. Still wired
 * for the earlier-sessions panel and the phone route; do not grow it.
 */
export function createRestoreHandlers(deps: RestoreExecutorDeps): {
  restoreCheckpoint: (
    id: string,
    checkpointIndex: number,
    targetSessionId?: string
  ) => Promise<RestoreResult>
  undoRestore: (id: string) => Promise<RestoreResult>
} {
  // H3: per-terminal async mutex. IPC (desktop) and HTTP (phone) both reach
  // this executor; two concurrent restores on the SAME terminal would each
  // pass the busy check, both kill, and the second rebind would clobber the
  // first's lineage/undo stack. Chain each op onto the terminal's tail so
  // restore/undo on one terminal strictly serialize (different terminals
  // still run in parallel). The tail self-cleans when it settles.
  const tails = new Map<string, Promise<unknown>>()
  const serialized = <T>(id: string, op: () => Promise<T>): Promise<T> => {
    const tail = tails.get(id) ?? Promise.resolve()
    const next = tail.then(op, op)
    tails.set(id, next)
    void next
      .catch(() => undefined)
      .finally(() => {
        if (tails.get(id) === next) tails.delete(id)
      })
    return next
  }
  return {
    restoreCheckpoint: (id, checkpointIndex, targetSessionId) =>
      serialized(id, () => restoreCheckpoint(deps, id, checkpointIndex, targetSessionId)),
    undoRestore: (id) => serialized(id, () => undoRestore(deps, id))
  }
}

export type RestoreHandlers = ReturnType<typeof createRestoreHandlers>

/** Minimal `ipcMain.handle` surface, so the IPC block is unit-testable and
 *  index.ts doesn't have to know the channel names (M10). */
export type IpcHandleFn = (
  channel: string,
  // `unknown` args, not `never[]`: electron's own `ipcMain.handle` takes
  // `...args: any[]`, and `any` is assignable to everything EXCEPT `never` —
  // so a `never[]` rest made `ipcMain.handle` itself unassignable here.
  listener: (event: unknown, ...args: unknown[]) => unknown
) => void

/**
 * Register the endpoint-restore IPC channels. Lives alongside the executor
 * (M10) so the channel names, argument order, and handler delegation change
 * in ONE file instead of across index.ts's IPC block.
 */
export function registerRestoreIpc(handle: IpcHandleFn, handlers: RestoreHandlers): void {
  // Renderer-supplied args arrive untyped; the handlers validate the id and
  // index themselves (unknown terminal / out-of-range checkpoint both fail
  // closed with a RestoreResult), so this boundary only restores the shapes.
  handle('agent:restore-checkpoint', (_e, id, checkpointIndex, targetSessionId) =>
    handlers.restoreCheckpoint(
      id as string,
      checkpointIndex as number,
      targetSessionId as string | undefined
    )
  )
}

async function restoreCheckpoint(
  deps: RestoreExecutorDeps,
  id: string,
  checkpointIndex: number,
  targetSessionId?: string
): Promise<RestoreResult> {
  const hit = deps.store.nodeAcrossWorkspaces(id)
  if (!hit || hit.node.kind !== 'terminal') {
    return fail(id, '', checkpointIndex, `No terminal '${id}' found.`)
  }
  const node = hit.node as TerminalNodeData
  const harness = harnessFor(node.command)
  if (!harness || lacksBecause('restore', harness.id) !== null) {
    return fail(id, node.name, checkpointIndex, planCheckpointRestore({
      command: node.command,
      sessionId: node.claudeSessionId,
      checkpointIndex,
      blocks: []
    }).reason ?? 'Endpoint restore is only supported for Claude Code.')
  }
  if (!node.claudeSessionId) {
    return fail(id, node.name, checkpointIndex, 'No bound Claude session file for this agent yet.')
  }
  // M1: every id that reaches claudeSessionFile (a bare path.join) must be
  // UUID-shaped — a tampered store file ('../../etc/x' as session id) would
  // otherwise escape the project dir and copy an arbitrary *.jsonl into a
  // session the agent will load. Refuse honestly at the executor boundary.
  if (!isSessionUuid(node.claudeSessionId)) {
    return fail(id, node.name, checkpointIndex, 'The bound session id is malformed — refusing to restore.')
  }

  // M1 again, for the renderer-supplied target: it reaches claudeSessionFile
  // via the plan's cutoffSessionId, so a non-UUID shape fails closed here.
  if (targetSessionId !== undefined && !isSessionUuid(targetSessionId)) {
    return fail(id, node.name, checkpointIndex, 'The target segment id is malformed — refusing to restore.')
  }

  const busy = busyReason(deps, id)
  if (busy) return fail(id, node.name, checkpointIndex, busy)

  // The lineage union is fetched ONLY for a targeted rewind: a plain rewind
  // stays a current-file read, never paying to parse every earlier segment.
  const blocks = await deps.traces.checkpointRefs(
    id,
    targetSessionId !== undefined ? { includeLineage: true } : undefined
  )
  const plan = planCheckpointRestore({
    command: node.command,
    sessionId: node.claudeSessionId,
    checkpointIndex,
    blocks,
    ...(targetSessionId !== undefined ? { targetSessionId } : {})
  })
  if (!plan.ok) {
    return fail(id, node.name, checkpointIndex, plan.reason ?? 'Restore not possible.')
  }
  if (plan.cutoffSessionId !== undefined && !isSessionUuid(plan.cutoffSessionId)) {
    return fail(id, node.name, checkpointIndex, 'The checkpoint session id is malformed — refusing to restore.')
  }

  const sourceFile = locateClaudeSessionFile(node.cwd, plan.cutoffSessionId ?? node.claudeSessionId, deps.projectsDir)
  if (!existsSync(sourceFile)) {
    return fail(id, node.name, checkpointIndex, 'The bound session file no longer exists.')
  }

  // A span at a time: a session past Node's string limit (about 512 MB) is never one string.
  const sourceLines = readFileLines(sourceFile)
  const newSessionId = randomUUID()
  const truncated = buildForkedSessionLinesAtUuid(sourceLines, {
    newSessionId,
    cutoffUuid: plan.cutoffUuid!
  })
  if (truncated.length === 0) {
    return fail(id, node.name, checkpointIndex, 'Checkpoint produced an empty session — refusing to restore.')
  }

  // H1: the entry busy check is stale by now — checkpointRefs awaited a
  // potentially multi-MB read+parse, during which the agent can go
  // idle→thinking (user types, a routine fires). Re-check immediately before
  // the kill (only synchronous work intervenes) so a mid-turn CLI is never
  // torn while writing the session file undo depends on.
  const stillBusy = busyReason(deps, id)
  if (stillBusy) return fail(id, node.name, checkpointIndex, stillBusy)
  // Before the kill: ending a running agent that cannot start again loses it.
  const cannot = deps.cannotStart?.(node) ?? null
  if (cannot) return fail(id, node.name, checkpointIndex, cannot)

  const destFile = claudeSessionFile(node.cwd, newSessionId, deps.projectsDir)
  const previousSessionId = node.claudeSessionId
  try {
    mkdirSync(path.dirname(destFile), { recursive: true })
    writeFileSync(destFile, `${truncated.join('\n')}\n`, 'utf8')
    await deps.ptys.killAndWait(id)
  } catch (error) {
    // H2: failure BEFORE the rebind — the node still points at the original
    // session (a kill timeout leaves the old tmux session alive), so drop
    // the orphaned truncated copy and report honestly.
    unlinkIfExists(destFile)
    return fail(id, node.name, checkpointIndex, `Restore failed before rebind: ${errorMessage(error)}`)
  }

  const updated = deps.store.updateNodeUnsafe(id, {
    ...withSessionLineage(node, newSessionId),
    restoreStack: pushRestorePoint(node.restoreStack ?? [], {
      sessionId: previousSessionId as string,
      at: Date.now(),
      rewoundToIndex: checkpointIndex
    })
  })
  if (!updated || updated.kind !== 'terminal') {
    // H2: the kill already landed but the rebind failed (node removed from
    // another workspace mid-restore) — respawn with the ORIGINAL binding so
    // the agent is never silently left dead, and drop the orphaned copy.
    unlinkIfExists(destFile)
    trySpawn(deps, node)
    return fail(id, node.name, checkpointIndex, 'Failed to rebind the agent to the restored session.')
  }

  if (deps.spawnTracked(updated as TerminalNodeData) === false) {
    return fail(id, node.name, checkpointIndex, 'The agent was rebound, but it could not be started: see its card.')
  }

  return {
    ok: true,
    id,
    name: node.name,
    checkpointIndex,
    sessionId: newSessionId,
    previousSessionId
  }
}

async function undoRestore(deps: RestoreExecutorDeps, id: string): Promise<RestoreResult> {
  const hit = deps.store.nodeAcrossWorkspaces(id)
  if (!hit || hit.node.kind !== 'terminal') {
    return fail(id, '', 0, `No terminal '${id}' found.`)
  }
  const node = hit.node as TerminalNodeData
  const stack = node.restoreStack ?? []
  if (stack.length === 0) {
    return fail(id, node.name, 0, 'Nothing to undo.')
  }

  const [point, ...rest] = stack
  if (!isSessionUuid(point.sessionId)) {
    return fail(id, node.name, restorePointIndex(point), 'The undo stack session id is malformed — refusing to undo.')
  }
  const targetFile = locateClaudeSessionFile(node.cwd, point.sessionId, deps.projectsDir)
  if (!existsSync(targetFile)) {
    return fail(id, node.name, restorePointIndex(point), 'The previous session file no longer exists — cannot undo.')
  }

  const busy = busyReason(deps, id)
  if (busy) return fail(id, node.name, restorePointIndex(point), busy)
  const cannot = deps.cannotStart?.(node) ?? null
  if (cannot) return fail(id, node.name, restorePointIndex(point), cannot)

  try {
    await deps.ptys.killAndWait(id)
  } catch (error) {
    // H2: a failed (timed-out) kill leaves the original session running and
    // the node untouched — report honestly instead of rebinding blind.
    return fail(id, node.name, restorePointIndex(point), `Undo failed before rebind: ${errorMessage(error)}`)
  }

  const updated = deps.store.updateNodeUnsafe(id, {
    ...withSessionLineage(node, point.sessionId),
    restoreStack: rest
  })
  if (!updated || updated.kind !== 'terminal') {
    // H2: killed but not rebound — respawn with the original binding.
    trySpawn(deps, node)
    return fail(id, node.name, restorePointIndex(point), 'Failed to rebind the agent during undo.')
  }

  if (deps.spawnTracked(updated as TerminalNodeData) === false) {
    return fail(id, node.name, restorePointIndex(point), 'The agent was rebound, but it could not be started: see its card.')
  }

  return {
    ok: true,
    id,
    name: node.name,
    checkpointIndex: restorePointIndex(point),
    sessionId: point.sessionId,
    previousSessionId: node.claudeSessionId,
    undone: true
  }
}

/**
 * Refusal reason when the agent is mid-turn, null when it is safe to kill.
 * 'thinking'/'waiting' mean the CLI may be writing the session file right
 * now; 'replied'/'idle'/untracked are quiet — but quiet ATTACHED state is not
 * the whole story (Sol r4 P1): a detached/background agent carrying an armed
 * dispatch or an observed open turn is invisible to phaseOf, and killing +
 * rebinding it would mutate a session mid-commissioned-work. Consulted at
 * BOTH guard points (entry and pre-kill re-check) by restore and undo alike.
 */
function busyReason(deps: RestoreExecutorDeps, id: string): string | null {
  const phase = deps.phaseOf?.(id)
  if (phase === 'thinking' || phase === 'waiting') {
    return `Agent is ${phase} — wait for the turn to finish before rewinding.`
  }
  if (deps.hasArmedDispatch?.(id)) {
    return 'Agent has a dispatch in flight — wait for it to settle before rewinding.'
  }
  if (deps.hasOpenWork?.(id)) {
    return 'Agent has an open turn in flight — wait for it to finish before rewinding.'
  }
  return null
}

/** Best-effort rollback respawn — never mask the original failure. */
function trySpawn(deps: RestoreExecutorDeps, node: TerminalNodeData): void {
  try {
    deps.spawnTracked(node)
  } catch {
    // The agent stays down; the returned failure already says the rebind failed.
  }
}

function unlinkIfExists(file: string): void {
  try {
    unlinkSync(file)
  } catch {
    // Already gone (or never written).
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function fail(
  id: string,
  name: string,
  checkpointIndex: number,
  reason: string
): RestoreResult {
  return { ok: false, id, name, checkpointIndex, reason }
}
