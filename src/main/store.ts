import { AsyncLocalStorage } from 'node:async_hooks'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { createHash, randomUUID } from 'node:crypto'
import {
  CanvasNode,
  Connection,
  NoteNodeData,
  BrowserNodeData,
  TerminalNodeData,
  WorkspaceList,
  WorkspaceMeta,
  WorkspaceState,
  legacyNoteName,
  noteNameFromContent,
  normalizeDirs,
  uniqueName
} from '../shared/model'
import { addDir, removeDir, setPrimary } from '../shared/workspace-dirs'
import { checkBrief } from '../shared/workspace-brief'
import { slugFor } from '../shared/workspace-slug'
import { recordLineageIds } from './lineage-spill'
import { lineageIdsOf } from './session-lineage'
import type { CookrewEvent, EventActor } from './event-log'
import { upgradeNode } from './node-upgrades'
import { multiInstanceDefault } from './launch-defaults'
import { isWorkspaceIcon } from '../shared/workspace-door'
import { slotsAmong, swapped } from '../shared/crew-slots'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from './atomic-file'
import type { RecoverableSnapshot } from './recoverable'

const DATA_DIR = cookrewHome()
const LEGACY_DATA_DIR = path.join(homedir(), '.cava')

// One-time migration from the pre-brand-merge data dir (~/.cava). Must run
// before anything touches DATA_DIR, so it lives at module scope — store.ts is
// the first main-process module imported that persists state.
if (!existsSync(DATA_DIR) && existsSync(LEGACY_DATA_DIR)) {
  try {
    renameSync(LEGACY_DATA_DIR, DATA_DIR)
  } catch (error) {
    console.error('Failed to migrate legacy data dir ~/.cava:', error)
  }
}
/**
 * A duration is a finite, non-negative count of milliseconds — anything else
 * is dropped rather than emitted (CookrewEvent.durationMs). One definition,
 * at the choke-point every emitter passes through, so no caller can put a NaN
 * or a negative into the log and skew every percentile ranked above it. A
 * clock that ran backwards is not a measurement; it is the absence of one.
 */
function isDuration(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

// All persistence paths derive from a base dir so tests can run a store
// against a temp directory instead of the real ~/.cookrew.
/** Parked workspace states held parsed; a canvas has a handful, not a fleet. */
const PARKED_STATE_CAP = 32

/** A person's words: made for this account alone (private-state.ts narrows those of older versions). */
const PRIVATE_DIR = { recursive: true, mode: PRIVATE_DIR_MODE } as const
const PRIVATE_FILE = { encoding: 'utf8', mode: PRIVATE_FILE_MODE } as const

const registryFile = (base: string): string => path.join(base, 'registry.json')
const workspacesDir = (base: string): string => path.join(base, 'workspaces')
const legacyWorkspaceFile = (base: string): string => path.join(base, 'workspace.json')
const legacyNotesDir = (base: string): string => path.join(base, 'notes')

interface Registry {
  workspaces: WorkspaceMeta[]
  /**
   * Last-focused workspace — a BOOT HINT, not the authority it used to be.
   *
   * It survives on disk under the old name so an existing registry.json keeps
   * working, but nothing reads it after construction. Which workspaces are
   * live is now residency (see `hydrated`); which one a seat is looking at is
   * focus, and once windows exist (step 3) focus is per-window, so a single
   * persisted value cannot express it.
   */
  activeId: string
}

/** Options a caller may pin; everything else is derived. */
export interface WorkspaceStoreOptions {
  /**
   * Hold more than one workspace hydrated at a time (marketplace §11).
   * OFF is today's behaviour exactly: switching evicts the workspace you left.
   */
  multiInstance?: boolean
  /**
   * The first workspace when there is nothing to load or migrate. Absent: the
   * desktop's own, "My Workspace" in the home folder. A sandbox device names its
   * boot's workspace here (sandbox-boot.ts · sandboxSeedOf), so its first
   * workspace is born with that name and that one folder: nothing to take over.
   */
  seed?: { readonly name: string; readonly dir: string }
  /**
   * How long a parked workspace's parse is trusted before its file is looked at
   * again, in ms. This process's own writes drop the parse at once whatever this
   * says; it only bounds how late ANOTHER process's write is seen. 0 (the
   * default) looks at the file on every read.
   */
  parkedRecheckMs?: number
}

/** What the app runs with: another Cookrew on this data dir is rare, and seen within this. */
export const PARKED_RECHECK_MS = 1_000

/** A workspace the process is holding in memory. */
interface HydratedSession {
  state: WorkspaceState
  /** Debounced save, bound to THIS workspace — never re-resolved at fire time. */
  saveTimer: NodeJS.Timeout | null
}

const MULTI_INSTANCE_DEFAULT = multiInstanceDefault()

/** A node found by a cross-workspace lookup, with its owning workspace. */
export interface WorkspaceNodeHit {
  node: CanvasNode
  workspaceId: string
}

/**
 * Source of truth for the active workspace (nodes/connections/notes) plus the
 * registry of all workspaces. Each workspace has its own directory under
 * ~/.cookrew/workspaces/<id>/ holding workspace.json and notes/*.md. Switching
 * saves the current workspace, loads the target, and emits 'switch' so the
 * main process can rebuild PTYs for the new canvas.
 */
export class WorkspaceStore extends EventEmitter {
  private registry: Registry

  /**
   * Workspaces held in memory. Was a single `state` field — the one thing
   * marketplace-architecture §11 calls the singleton, because it made "live"
   * and "looked at" the same word.
   */
  private readonly hydrated = new Map<string, HydratedSession>()

  /** Which workspace the desktop is looking at. A label, not a lifetime. */
  private focused: string

  /**
   * WHAT ONE REQUEST IS LOOKING AT, when that is not the desktop's workspace.
   *
   * Focus was one value for every device, so a phone choosing a workspace moved
   * the desktop's screen (box user test 2, bug 10; ruling 11-04: switching is
   * focus only). A phone now names the workspace it is on with each request,
   * and for that request's whole async life every focus-bound read and write
   * answers for that workspace. `focused` itself never moves.
   */
  private readonly seat = new AsyncLocalStorage<string | undefined>()

  /** The last file operation queued for each note (queueNoteFile). */
  private readonly noteFiles = new Map<string, Promise<void>>()

  private readonly multiInstance: boolean

  private readonly parkedRecheckMs: number

  constructor(private baseDir = DATA_DIR, options: WorkspaceStoreOptions = {}) {
    super()
    this.multiInstance = options.multiInstance ?? MULTI_INSTANCE_DEFAULT
    this.parkedRecheckMs = options.parkedRecheckMs ?? 0
    this.freshInstall = !existsSync(registryFile(this.baseDir)) && !existsSync(legacyWorkspaceFile(this.baseDir))
    // Turns the context hooks on NOW. The first enterWith of a process turns them
    // on mid-flight, and work already waiting at that moment inherited that seat.
    this.seat.enterWith(undefined)
    const loaded = loadRegistry(this.baseDir, options.seed)
    this.registry = withSlugs(loaded)
    // Persist a backfill immediately: a slug is FROZEN, and a slug that only
    // exists in memory would be re-minted on the next boot — which is exactly
    // the moving address the freeze rule exists to prevent. Cheap and once.
    if (this.registry.workspaces.some((w, i) => w.slug !== loaded.workspaces[i]?.slug)) {
      saveRegistry(this.baseDir, this.registry)
    }
    // The persisted hint may name a workspace that no longer exists — another
    // window's registry write, or a hand edit. Focus must still land somewhere.
    const hint = this.registry.activeId
    this.focused = this.registry.workspaces.some((w) => w.id === hint)
      ? hint
      : this.registry.workspaces[0].id
    this.hydrate(this.focused)
  }

  // ---- residency ----

  /**
   * The session for a workspace, loading it if the store is not already
   * holding one. Nothing is retained if the load throws.
   */
  private hydrate(id: string): HydratedSession {
    const existing = this.hydrated.get(id)
    if (existing) return existing
    const session: HydratedSession = {
      state: this.namedByRegistry(id, loadWorkspaceState(this.baseDir, id)),
      saveTimer: null
    }
    this.hydrated.set(id, session)
    this.across = null
    return session
  }

  /**
   * The registry holds the name. A file can lag it: an older build renamed a
   * parked workspace without writing its file, and the header read the file.
   */
  private namedByRegistry(id: string, state: WorkspaceState): WorkspaceState {
    const meta = this.registry.workspaces.find((w) => w.id === id)
    return meta === undefined || meta.name === state.name ? state : { ...state, name: meta.name }
  }

  /** Workspace ids currently held in memory. */
  resident(): string[] {
    return [...this.hydrated.keys()]
  }

  private takenSlugs(): string[] {
    return this.registry.workspaces.map((w) => w.slug).filter((s): s is string => !!s)
  }

  /** Whether the store is holding this workspace in memory. A read, never a promise to keep it. */
  isResident(id: string): boolean {
    return this.hydrated.has(id)
  }

  /**
   * Stop holding a workspace, flushing it first — an evicted edit must never
   * be a lost edit. No-op if it was not resident.
   */
  private evict(id: string): void {
    const session = this.hydrated.get(id)
    if (!session) return
    this.flushSession(id, session)
    this.hydrated.delete(id)
    this.across = null
  }

  /**
   * Stop holding a workspace, flushing it first. The drain's teardown half —
   * see session-registry.ts for why nothing may PIN a session, only observe
   * that nothing is true about it any more.
   *
   * Refuses to drop the focused workspace: focus is one of the liveness facts,
   * so being asked to release it means the caller's facts are wrong, and
   * dropping it would leave the store with no canvas to render.
   */
  releaseSession(workspaceId: string): boolean {
    if (workspaceId === this.focused) return false
    if (!this.hydrated.has(workspaceId)) return false
    this.evict(workspaceId)
    return true
  }

  /**
   * The workspace this call is FOR: the seat when the request has one that
   * still exists, the desktop's focus otherwise. Every focus-bound read and
   * write goes through here; only what is about the desktop's screen itself
   * (switching, the 'change' push, eviction) reads `focused` directly.
   */
  private get here(): string {
    const seat = this.seat.getStore()
    return seat !== undefined && this.registry.workspaces.some((w) => w.id === seat) ? seat : this.focused
  }

  /** What the desktop's window shows, whoever is asking. */
  get deskId(): string {
    return this.focused
  }

  /** Run `work` as a device whose seat is this workspace. */
  inSeat<T>(workspaceId: string, work: () => T): T {
    return this.seat.run(workspaceId, work)
  }

  /** Take a seat for the rest of the current request (mobile-api's choke point). */
  enterSeat(workspaceId: string): void {
    this.seat.enterWith(workspaceId)
  }

  /**
   * A SEAT ENDS AT THE STORE'S DOOR. A listener is the desktop's push, the event
   * log, every phone's stream: none of them is the request that caused the
   * event, so none may read that request's seat as focus. Without this a phone
   * editing its own canvas made `broadcast` send that canvas to the desktop.
   */
  override emit(event: string | symbol, ...args: unknown[]): boolean {
    if (this.seat.getStore() === undefined) return super.emit(event, ...args)
    return this.seat.exit(() => super.emit(event, ...args))
  }

  /** Test seam: the data dir this store was built against. */
  get baseDirForTests(): string {
    return this.baseDir
  }

  // ---- workspace registry ----

  /** Whether this store holds more than one workspace at a time. */
  get isMultiInstance(): boolean {
    return this.multiInstance
  }

  /** Which workspace a seat is looking at. */
  get focusedId(): string {
    return this.here
  }

  /** The focused workspace's canvas. */
  get focusedState(): WorkspaceState {
    return this.hydrate(this.here).state
  }

  /** Meta of the focused workspace, or undefined if the registry is empty. */
  focusedMeta(): WorkspaceMeta | undefined {
    return this.registry.workspaces.find((w) => w.id === this.here)
  }

  list(): WorkspaceList {
    return { workspaces: this.registry.workspaces, activeId: this.here }
  }

  /** The list as the desktop sees it: what every 'workspaces' listener is told. */
  private deskList(): WorkspaceList {
    return { workspaces: this.registry.workspaces, activeId: this.focused }
  }


  activeMeta(): WorkspaceMeta {
    return this.focusedMeta() ?? this.registry.workspaces[0]
  }

  /**
   * The workspace a URL slug addresses (step 3 route scope). Undefined for an
   * unknown slug, which the router answers 404 rather than falling back to
   * focus — silently serving a different workspace than the URL names is the
   * exact confusion slugs exist to end.
   */
  bySlug(slug: string): WorkspaceMeta | undefined {
    return this.registry.workspaces.find((w) => w.slug === slug)
  }

  /** A workspace's URL slug. */
  slugOf(workspaceId: string): string | undefined {
    return this.registry.workspaces.find((w) => w.id === workspaceId)?.slug
  }

  metaByName(name: string): WorkspaceMeta | undefined {
    return this.registry.workspaces.find((w) => w.name.toLowerCase() === name.toLowerCase())
  }

  createWorkspace(name: string, dir: string, icon = '🗂'): WorkspaceMeta {
    const finalName = uniqueName(
      name.trim() || 'Workspace',
      this.registry.workspaces.map((w) => w.name)
    )
    const meta: WorkspaceMeta = {
      id: randomUUID(),
      name: finalName,
      dir,
      dirs: [dir],
      icon,
      slug: slugFor({ name: finalName }, this.takenSlugs())
    }
    this.registry = { ...this.registry, workspaces: [...this.registry.workspaces, meta] }
    // Seed an empty canvas file so the switch loads cleanly.
    this.forgetParked(meta.id)
    saveWorkspaceState(this.baseDir, meta.id, { name: meta.name, dir, dirs: [dir], nodes: [], connections: [] })
    saveRegistry(this.baseDir, this.registry)
    this.emit('workspaces', this.deskList())
    this.emitOp('workspace.created', meta.id, meta.name, meta.id)
    return meta
  }

  /**
   * Create a workspace pre-seeded with nodes and connections (team fork).
   * Note bodies are mirrored as real .md files like persistNoteFile does for
   * the active workspace. Does NOT switch — callers switch when ready.
   */
  createWorkspaceWithState(
    name: string,
    dir: string,
    nodes: CanvasNode[],
    connections: Connection[],
    icon = '⑂',
    dirs?: string[]
  ): WorkspaceMeta {
    const finalName = uniqueName(
      name.trim() || 'Workspace',
      this.registry.workspaces.map((w) => w.name)
    )
    const finalDirs = normalizeDirs({ dir, dirs })
    const primary = finalDirs[0] ?? dir
    const meta: WorkspaceMeta = {
      id: randomUUID(),
      name: finalName,
      dir: primary,
      dirs: finalDirs,
      icon,
      slug: slugFor({ name: finalName }, this.takenSlugs())
    }
    this.registry = { ...this.registry, workspaces: [...this.registry.workspaces, meta] }
    this.forgetParked(meta.id)
    saveWorkspaceState(this.baseDir, meta.id, { name: finalName, dir: primary, dirs: finalDirs, nodes, connections })
    try {
      const notesDir = path.join(workspacesDir(this.baseDir), meta.id, 'notes')
      const notes = nodes.filter((n): n is NoteNodeData => n.kind === 'note')
      if (notes.length > 0) mkdirSync(notesDir, PRIVATE_DIR)
      for (const note of notes) {
        writeFileSync(path.join(notesDir, `${note.id}.md`), note.content, PRIVATE_FILE)
      }
    } catch (error) {
      console.error('Failed to mirror forked note files:', error)
    }
    saveRegistry(this.baseDir, this.registry)
    this.emit('workspaces', this.deskList())
    this.emitOp('workspace.created', meta.id, meta.name, meta.id, 'team fork')
    return meta
  }

  /**
   * Persist the current workspace, load the target, and emit 'switch' with the
   * outgoing terminal ids so the caller can tear down their PTYs. Returns the
   * target meta, or throws if the id is unknown.
   */
  switchWorkspace(id: string): WorkspaceMeta {
    // A switch moves the DESKTOP, so it never runs as a seat: removing the
    // workspace on the desktop's screen from a phone lands here.
    if (this.seat.getStore() !== undefined) return this.seat.exit(() => this.switchWorkspace(id))
    const target = this.registry.workspaces.find((w) => w.id === id)
    if (!target) throw new Error(`Workspace '${id}' not found`)
    if (id === this.focused) return target

    // The clock starts at INITIATION and stops after the 'switch' listener has
    // run, because that listener is the switch: index.ts detaches the outgoing
    // PTYs and boots the incoming ones inside it, synchronously. Timing only
    // the bookkeeping above would report a couple of milliseconds for
    // something the user waits seconds on.
    const startedAt = Date.now()
    const previousTerminalIds = this.terminals().map((t) => t.id)
    const leaving = this.focused

    // Durability BEFORE bookkeeping. The outgoing canvas may hold up to 300ms
    // of debounced edits; writing the registry first opens a crash window in
    // which the app reopens on the new workspace having lost them. The edits
    // are the user's work, the hint is a convenience — order accordingly.
    if (this.multiInstance) {
      const session = this.hydrated.get(leaving)
      if (session) this.flushSession(leaving, session)
    } else {
      // Flag OFF is today's behaviour exactly: one workspace resident, the one
      // you left dropped — flushed on the way out by evict().
      this.evict(leaving)
    }

    this.focused = id
    // The hint, so the next boot opens where this one left off. Focus itself
    // stops living on disk here — once windows exist it is per-window, and one
    // persisted value cannot say what two windows are looking at.
    this.registry = { ...this.registry, activeId: id }
    saveRegistry(this.baseDir, this.registry)
    this.hydrate(id)

    this.emit('switch', { previousTerminalIds })
    this.emit('workspaces', this.deskList())
    this.emit('change', this.focusedState)
    this.emitOp(
      'workspace.switched',
      target.id,
      target.name,
      target.id,
      undefined,
      Date.now() - startedAt
    )
    return target
  }

  renameWorkspace(id: string, raw: string): void {
    const name = raw.trim()
    if (!name) throw new Error('Give the workspace a name.')
    if (!this.registry.workspaces.some((w) => w.id === id)) throw new Error(`Workspace '${id}' not found`)
    const taken = this.registry.workspaces.find((w) => w.id !== id && w.name.toLowerCase() === name.toLowerCase())
    if (taken) throw new Error(`Another workspace is already called "${taken.name}".`)
    this.registry = {
      ...this.registry,
      workspaces: this.registry.workspaces.map((w) => (w.id === id ? { ...w, name } : w))
    }
    saveRegistry(this.baseDir, this.registry)
    // A rename lands on the canvas wherever it is: in memory, or in its file.
    if (this.fileSafeToPatch(id)) this.patchWorkspace(id, (state) => ({ ...state, name }))
    this.emit('workspaces', this.deskList())
    this.emitOp('workspace.renamed', id, name, id)
  }

  /**
   * A parked file that cannot be read must not be written: a load falls back to
   * an empty canvas, so a patch would replace a torn file, still recoverable,
   * with nothing. The registry has the name, and namedByRegistry reads it there.
   */
  private fileSafeToPatch(id: string): boolean {
    if (this.hydrated.has(id)) return true
    try {
      loadWorkspaceStateStrict(this.baseDir, id)
      return true
    } catch (error) {
      console.error(`Workspace ${id} could not be read, so its file was left as it is:`, error)
      return false
    }
  }

  /** A workspace's mark. Throws on an unknown workspace or anything but one short mark. */
  setWorkspaceIcon(id: string, icon: unknown): void {
    if (!this.registry.workspaces.some((w) => w.id === id)) throw new Error(`Workspace '${id}' not found`)
    if (!isWorkspaceIcon(icon)) throw new Error('Pick one icon.')
    this.registry = {
      ...this.registry,
      workspaces: this.registry.workspaces.map((w) => (w.id === id ? { ...w, icon: icon.trim() } : w))
    }
    saveRegistry(this.baseDir, this.registry)
    this.emit('workspaces', this.deskList())
  }

  /**
   * A SERVED WORKSPACE STAYS MARKED (plan docs/hitl-cross-workspace-2026-11-15):
   * the served contexts live in memory, so after a restart a customer's
   * workspace would look like the owner's own and its agents would land in the
   * owner's HITL bar. The mark rides the list every surface already reads.
   */
  markServed(id: string): void {
    const target = this.registry.workspaces.find((w) => w.id === id)
    if (!target) throw new Error(`Workspace '${id}' not found`)
    if (target.served === true) return
    this.registry = {
      ...this.registry,
      workspaces: this.registry.workspaces.map((w) => (w.id === id ? { ...w, served: true } : w))
    }
    saveRegistry(this.baseDir, this.registry)
    this.emit('workspaces', this.deskList())
  }

  /**
   * The owner's one-line brief (shared/workspace-brief.ts); a blank one
   * clears it. Throws on an unknown workspace or a brief that fails the check,
   * changing nothing. An unchanged brief is no event.
   */
  setWorkspaceBrief(id: string, raw: unknown): void {
    const target = this.registry.workspaces.find((w) => w.id === id)
    if (!target) throw new Error(`Workspace '${id}' not found`)
    const checked = checkBrief(raw)
    if (!checked.ok) throw new Error(checked.reason)
    if ((target.brief ?? '') === checked.brief) return
    this.registry = {
      ...this.registry,
      workspaces: this.registry.workspaces.map((w) => (w.id === id ? withBrief(w, checked.brief) : w))
    }
    saveRegistry(this.baseDir, this.registry)
    this.emit('workspaces', this.deskList())
  }

  /**
   * Delete a workspace and its on-disk state/notes. Never removes the last
   * workspace; if the removed one is active, switches to another first (the
   * caller's 'switch' handler rebuilds PTYs). Returns the switch target id
   * when a switch happened, else null.
   */
  removeWorkspace(id: string): string | null {
    if (this.registry.workspaces.length <= 1) {
      throw new Error('Cannot remove the last workspace')
    }
    if (!this.registry.workspaces.some((w) => w.id === id)) {
      throw new Error(`Workspace '${id}' not found`)
    }
    let switchedTo: string | null = null
    if (id === this.focused) {
      const other = this.registry.workspaces.find((w) => w.id !== id)
      if (other) {
        this.switchWorkspace(other.id) // saves current, boots the target
        switchedTo = other.id
      }
    }
    // Stop holding it BEFORE the files go: a resident session whose partition
    // has been deleted would keep rewriting the directory from its save timer.
    const doomed = this.hydrated.get(id)
    if (doomed) {
      if (doomed.saveTimer) clearTimeout(doomed.saveTimer)
      this.hydrated.delete(id)
    }
    this.forgetParked(id)
    const removedMeta = this.registry.workspaces.find((w) => w.id === id)
    this.registry = {
      ...this.registry,
      workspaces: this.registry.workspaces.filter((w) => w.id !== id)
    }
    saveRegistry(this.baseDir, this.registry)
    this.emitOp('workspace.deleted', id, removedMeta?.name ?? id, id)
    try {
      rmSync(path.join(workspacesDir(this.baseDir), id), { recursive: true, force: true })
    } catch (error) {
      console.error('Failed to delete workspace files:', error)
    }
    this.emit('workspaces', this.deskList())
    return switchedTo
  }

  // ---- workspace directories (multi-dir model) ----

  /** Working directories of the active workspace, primary first. */
  dirs(): string[] {
    return this.focusedState.dirs
  }

  private applyDirs(id: string, nextDirs: string[]): WorkspaceList {
    const dirs = normalizeDirs({ dirs: nextDirs })
    if (dirs.length === 0) throw new Error('A workspace must keep at least one directory')
    const primary = dirs[0]
    this.registry = {
      ...this.registry,
      workspaces: this.registry.workspaces.map((w) =>
        w.id === id ? { ...w, dir: primary, dirs } : w
      )
    }
    const session = this.hydrated.get(id)
    if (session) {
      this.mutateIn(id, { ...session.state, dir: primary, dirs })
    } else {
      // Not held in memory: patch its on-disk state directly.
      const state = loadWorkspaceState(this.baseDir, id)
      this.forgetParked(id)
      saveWorkspaceState(this.baseDir, id, { ...state, dir: primary, dirs })
    }
    saveRegistry(this.baseDir, this.registry)
    this.emit('workspaces', this.deskList())
    return this.list()
  }

  private workspaceDirs(id: string): string[] {
    const meta = this.registry.workspaces.find((w) => w.id === id)
    if (!meta) throw new Error(`Workspace '${id}' not found`)
    return this.hydrated.get(id)?.state.dirs ?? meta.dirs
  }

  addWorkspaceDir(id: string, dir: string): WorkspaceList {
    return this.applyDirs(id, addDir(this.workspaceDirs(id), dir))
  }

  removeWorkspaceDir(id: string, dir: string): WorkspaceList {
    const inUse =
      this.hydrated.has(id) &&
      this.stateOf(id).nodes.some((n) => n.kind === 'terminal' && n.cwd === dir)
    return this.applyDirs(id, removeDir(this.workspaceDirs(id), dir, inUse))
  }

  setPrimaryDir(id: string, dir: string): WorkspaceList {
    return this.applyDirs(id, setPrimary(this.workspaceDirs(id), dir))
  }

  /** Repoint a terminal's cwd to one of the workspace's directories. */
  setTerminalCwd(nodeId: string, dir: string): TerminalNodeData {
    const node = this.node(nodeId)
    if (!node || node.kind !== 'terminal') throw new Error('Not a terminal node')
    if (!this.focusedState.dirs.includes(dir)) {
      throw new Error(`'${dir}' is not a directory of this workspace`)
    }
    return this.updateNodeUnsafe(nodeId, { cwd: dir }) as TerminalNodeData
  }

  // ---- resident-workspace state ----

  /**
   * Replace a resident workspace's canvas, emitting 'change' only when it is
   * the one being looked at — a background edit is real, but no seat is
   * rendering it.
   */
  private mutateIn(workspaceId: string, next: WorkspaceState): void {
    const session = this.hydrate(workspaceId)
    session.state = next
    this.across = null
    // 'change' stays FOCUSED-ONLY: the desktop renderer and every unslugged
    // consumer are built on it meaning "the canvas on screen changed", and
    // widening it would push background workspaces at them.
    if (workspaceId === this.focused) this.emit('change', next)
    // 'workspace-change' is the scoped channel — every resident mutation,
    // tagged with its workspace. Without it a phone reading /<slug> for a
    // workspace nobody is looking at receives silence, because the only
    // change signal that existed was the focused one (marketplace §11).
    this.emit('workspace-change', { workspaceId, state: next })
    this.scheduleSave(workspaceId)
  }

  private mutate(next: WorkspaceState): void {
    this.mutateIn(this.here, next)
  }

  /**
   * Debounce a save for ONE workspace.
   *
   * The target is captured HERE, at schedule time, rather than read from focus
   * when the timer fires. The old code did the latter and stayed correct only
   * because switchWorkspace flushed before moving focus; with N sessions
   * resident that ordering guarantee is gone, and a save landing under
   * whichever workspace happened to be focused 300ms later would corrupt both.
   */
  private scheduleSave(workspaceId: string): void {
    const session = this.hydrated.get(workspaceId)
    if (!session) return
    if (session.saveTimer) clearTimeout(session.saveTimer)
    session.saveTimer = setTimeout(() => {
      session.saveTimer = null
      this.forgetParked(workspaceId)
      saveWorkspaceState(this.baseDir, workspaceId, session.state)
    }, 300)
  }

  private flushSession(workspaceId: string, session: HydratedSession): void {
    if (session.saveTimer) {
      clearTimeout(session.saveTimer)
      session.saveTimer = null
    }
    this.forgetParked(workspaceId)
    saveWorkspaceState(this.baseDir, workspaceId, session.state)
  }

  /**
   * Write every resident workspace's debounced state now (app quit) — a node
   * change within the 300ms save window would otherwise be lost. All of them,
   * not just the focused one: a background session's work is no less real.
   */
  flush(): void {
    for (const [id, session] of this.hydrated) this.flushSession(id, session)
  }

  /** Notes directory of ANY workspace — resident or not. */
  notesDirOf(workspaceId: string): string {
    return path.join(workspacesDir(this.baseDir), workspaceId, 'notes')
  }

  // ---- lookups ----

  node(id: string): CanvasNode | undefined {
    return this.focusedState.nodes.find((n) => n.id === id)
  }

  nodeByName(name: string, kind?: CanvasNode['kind']): CanvasNode | undefined {
    return this.focusedState.nodes.find(
      (n) => n.name.toLowerCase() === name.toLowerCase() && (!kind || n.kind === kind)
    )
  }

  /**
   * The workspace a node id lives in, across ALL workspaces — the active one
   * first, then each inactive workspace's persisted state. Error paths use it
   * to tell a user their terminal lives in workspace A while B is active
   * (node()/terminals() are active-scoped and can't see across the switch).
   * Returns undefined when no workspace contains the node.
   */
  workspaceOfNode(id: string): WorkspaceMeta | undefined {
    if (this.focusedState.nodes.some((n) => n.id === id)) return this.activeMeta()
    for (const meta of this.registry.workspaces) {
      if (meta.id === this.here) continue
      try {
        const raw = JSON.parse(
          readFileSync(workspaceFile(this.baseDir, meta.id), 'utf8')
        ) as WorkspaceState
        if (raw.nodes?.some((n) => n.id === id)) return meta
      } catch {
        // Unreadable/missing workspace file — skip it.
      }
    }
    return undefined
  }

  terminals(): TerminalNodeData[] {
    return this.focusedState.nodes.filter((n): n is TerminalNodeData => n.kind === 'terminal')
  }

  notes(): NoteNodeData[] {
    return this.focusedState.nodes.filter((n): n is NoteNodeData => n.kind === 'note')
  }

  browsers(): BrowserNodeData[] {
    return this.focusedState.nodes.filter((n): n is BrowserNodeData => n.kind === 'browser')
  }

  /** Everything directly connected to the given node id. */
  connectedTo(id: string): CanvasNode[] {
    const ids = this.focusedState.connections
      .filter((c) => c.a === id || c.b === id)
      .map((c) => (c.a === id ? c.b : c.a))
    return ids.map((nid) => this.node(nid)).filter((n): n is CanvasNode => n !== undefined)
  }

  isConnected(aId: string, bId: string): boolean {
    return this.focusedState.connections.some(
      (c) => (c.a === aId && c.b === bId) || (c.a === bId && c.b === aId)
    )
  }

  // ---- observability choke-point (note observability-event-log-spec) ----
  //
  // EVERY mutating op below funnels through emitOp, so the 'op' event stream
  // can never diverge from state. index.ts appends the stream to the durable
  // EventLog and broadcasts it (renderer + mobile SSE). Metadata only.

  private opContext: { actor: EventActor; via: string | null } = { actor: 'user', via: null }

  /**
   * Scope actor/via labels around SYNCHRONOUS store calls (all mutations are
   * sync): the CLI wraps orch verbs (recruit/dismiss/fork) so their events
   * carry the acting party and a semantic type refinement.
   */
  withOpContext<T>(ctx: { actor?: EventActor; via?: string | null }, fn: () => T): T {
    const previous = this.opContext
    this.opContext = { ...previous, ...ctx }
    try {
      return fn()
    } finally {
      this.opContext = previous
    }
  }

  private emitOp(
    type: string,
    entityId: string,
    entityName: string,
    workspaceId: string,
    details?: string,
    durationMs?: number
  ): void {
    const ws = this.registry.workspaces.find((w) => w.id === workspaceId)
    const event: CookrewEvent = {
      type,
      entityId,
      entityName,
      workspaceId,
      workspaceName: ws?.name ?? workspaceId,
      actor: this.opContext.actor,
      timestamp: Date.now(),
      ...(details !== undefined ? { details } : {}),
      ...(isDuration(durationMs) ? { durationMs } : {})
    }
    this.emit('op', event)
  }

  // Recovery snapshot hook (agent-recover): captured just before a terminal
  // node is hard-removed, so recoverAgent can restore it as it was.
  private onTerminalRemoved: ((snapshot: RecoverableSnapshot) => void) | null = null
  setTerminalRemovedHook(fn: (snapshot: RecoverableSnapshot) => void): void {
    this.onTerminalRemoved = fn
  }

  /**
   * Snapshot a terminal for recovery ahead of an EXTERNAL kill that bypasses
   * removeNode — notably workspace delete, which kills tmux + rm's the state
   * dir directly (HIGH-1). Resolves the node across workspaces so an inactive
   * workspace's terminals are captured too.
   */
  snapshotTerminal(id: string): void {
    const hit = this.nodeAcrossWorkspaces(id)
    if (hit && hit.node.kind === 'terminal') this.captureRecoverable(hit.node, hit.workspaceId)
  }

  private captureRecoverable(node: CanvasNode, workspaceId: string): void {
    if (!this.onTerminalRemoved || node.kind !== 'terminal') return
    const workspaceName =
      this.registry.workspaces.find((w) => w.id === workspaceId)?.name ?? workspaceId
    const peers = this.connectedToAcross(node.id).map((h) => h.node.id)
    this.onTerminalRemoved({
      node,
      workspaceId,
      workspaceName,
      peers,
      savedAt: Date.now()
    })
  }

  /**
   * Ops living outside the store (role/team saves, a turn completing in the
   * tracker) still go through here — one choke-point, so the event stream can
   * never diverge from state. `durationMs` is how a caller that measured
   * something reports it; omit it and the event is untimed, as before.
   */
  /**
   * Ops living outside the store (a rotation rebind, a turn completing in
   * the tracker) still go through here — one choke-point, so the event
   * stream can never diverge from state, even for background workspaces.
   */
  recordEventIn(
    workspaceId: string,
    type: string,
    entityId: string,
    entityName: string,
    details?: string,
    durationMs?: number
  ): void {
    if (!this.registry.workspaces.some((workspace) => workspace.id === workspaceId)) {
      throw new Error(`Workspace '${workspaceId}' not found`)
    }
    this.emitOp(type, entityId, entityName, workspaceId, details, durationMs)
  }

  recordEvent(
    type: string,
    entityId: string,
    entityName: string,
    details?: string,
    durationMs?: number
  ): void {
    this.recordEventIn(this.here, type, entityId, entityName, details, durationMs)
  }

  private createdType(kind: CanvasNode['kind']): string {
    if (kind === 'terminal') {
      if (this.opContext.via === 'recruit') return 'terminal.recruited'
      if (this.opContext.via === 'fork') return 'terminal.forked'
      return 'terminal.created'
    }
    return kind === 'note' ? 'note.created' : 'browser.created'
  }

  private removedType(kind: CanvasNode['kind']): string {
    if (kind === 'terminal') {
      return this.opContext.via === 'dismiss' ? 'terminal.dismissed' : 'terminal.killed'
    }
    return kind === 'note' ? 'note.deleted' : 'browser.closed'
  }

  // ---- cross-workspace lookups & edges (orchestration spans canvases) ----
  //
  // Edges between nodes of different workspaces are MIRRORED: the same
  // Connection {id,a,b} lives in BOTH endpoint workspaces' lists (decision
  // in note cross-workspace-orch-fix-dec). Renderers drop edges whose far
  // endpoint is not on the local canvas; the store resolves them here.

  /**
   * Parked workspaces, parsed once per version of their file.
   *
   * stateOf is the floor under every cross-workspace question, and those are
   * asked constantly: terminalsAcross twice during boot and again on every
   * oracle sweep, nodeAcrossWorkspaces inside TraceReader.watchSpec — so once
   * per card per checkpoint poll, per watch re-arm. Each of those used to
   * read AND JSON.parse every parked workspace.json, synchronously, on the
   * Electron main thread. The stamp is the file's own identity, so a write
   * by anyone (this process or another instance) invalidates it; a hit costs
   * one statSync instead of a read plus a parse.
   */
  private parked = new Map<string, { stamp: string; state: WorkspaceState; checkedAt: number }>()

  /**
   * Every node of every workspace by id, for nodeAcrossWorkspaces. The sweeps
   * ask it about every agent the registry ever knew (1,475 on the owner's Mac,
   * 224 of them on a canvas), and each miss used to stat every parked file and
   * walk every node: 49 ms of main thread per sweep, every 2.5 s.
   *
   * Null = a canvas moved since it was built. `until` = when the parked files
   * are due another look (performance.now()).
   */
  private across: {
    registry: Registry
    until: number
    states: ReadonlyMap<string, WorkspaceState>
    nodes: ReadonlyMap<string, WorkspaceNodeHit>
  } | null = null

  /**
   * Forget a parked parse. saveWorkspaceState writes in place, so the inode
   * never changes and the stamp rests on size+mtime — sound on APFS (measured:
   * 200 same-size rewrites, zero stamp collisions) but a same-length patch on
   * a coarse-granularity mount could read stale for a tick. Dropping the entry
   * at the write removes the question.
   */
  private forgetParked(id: string): void {
    this.parked.delete(id)
    this.across = null
  }

  /**
   * Active workspace state from memory (fresh); a parked one from disk, or
   * from the parse held for its current file version.
   *
   * ALIASING: repeat callers now share ONE state object where each used to
   * get a private parse. Every writer in this class spreads rather than
   * mutates, and no reader of workspaceState/terminalsAcross/
   * nodeAcrossWorkspaces edits a node in place — that is what makes this
   * safe, and it is a contract, not an accident.
   */
  private stateOf(id: string): WorkspaceState {
    const live = this.hydrated.get(id)
    if (live) return live.state
    const held = this.parked.get(id)
    if (held && this.parkedRecheckMs > 0 && performance.now() - held.checkedAt < this.parkedRecheckMs) return held.state
    const file = workspaceFile(this.baseDir, id)
    let stamp: string | null = null
    try {
      const info = statSync(file)
      stamp = `${info.size}:${info.mtimeMs}:${info.ino}`
    } catch {
      // No file (or an unreadable one): fall through uncached, exactly as
      // before — loadWorkspaceState owns that story and its default.
    }
    if (stamp !== null) {
      if (held && held.stamp === stamp) {
        this.parked.set(id, { ...held, checkedAt: performance.now() })
        return held.state
      }
    }
    const state = this.namedByRegistry(id, loadWorkspaceState(this.baseDir, id))
    if (stamp !== null) {
      this.parked.delete(id) // re-insert last: Map order is the LRU order
      this.parked.set(id, { stamp, state, checkedAt: performance.now() })
      while (this.parked.size > PARKED_STATE_CAP) {
        const oldest = this.parked.keys().next()
        if (oldest.done === true) break
        this.parked.delete(oldest.value)
      }
    }
    return state
  }

  /** Read-only state of ANY workspace (active from memory, inactive from disk). */
  workspaceState(id: string): WorkspaceState {
    return this.stateOf(id)
  }

  /**
   * This launch made the registry: nobody has used this app here before. Read
   * before the registry is seeded, so an install emptied by hand is not new.
   */
  readonly freshInstall: boolean

  /** Anything of the person's own on this Mac: a second workspace, or a card in any. */
  hasContent(): boolean {
    const { workspaces } = this.registry
    return workspaces.length > 1 || workspaces.some((w) => this.stateOf(w.id).nodes.length > 0)
  }

  /** Terminal node ids of ONE workspace (active from memory, inactive from disk). */
  terminalIdsOf(workspaceId: string): string[] {
    return this.stateOf(workspaceId)
      .nodes.filter((n) => n.kind === 'terminal')
      .map((n) => n.id)
  }

  /** Browser node ids of ONE workspace, including a parked workspace on disk. */
  browserIdsOf(workspaceId: string): string[] {
    return this.stateOf(workspaceId)
      .nodes.filter((n) => n.kind === 'browser')
      .map((n) => n.id)
  }

  /** Terminal node ids across ALL workspaces — the sessions the app owns. */
  allTerminalIds(): string[] {
    const ids: string[] = []
    for (const w of this.registry.workspaces) {
      for (const n of this.stateOf(w.id).nodes) {
        if (n.kind === 'terminal') ids.push(n.id)
      }
    }
    return ids
  }

  /**
   * Strict variant for the orphan reaper: a workspace file that exists but
   * fails to load THROWS instead of contributing an empty node list. The
   * lenient loader is right for rendering (a corrupt file shouldn't crash the
   * UI), but the reaper must fail SAFE — treating a parked team's terminals
   * as unowned because its JSON was momentarily corrupt would kill them.
   * A legitimately-absent file still counts as an empty workspace.
   */
  allTerminalIdsStrict(): string[] {
    const ids: string[] = []
    for (const w of this.registry.workspaces) {
      const state =
        this.hydrated.get(w.id)?.state ?? loadWorkspaceStateStrict(this.baseDir, w.id)
      for (const n of state.nodes) {
        if (n.kind === 'terminal') ids.push(n.id)
      }
    }
    return ids
  }

  /** Strict ownership set for browser-profile reaping; corrupt state aborts. */
  allBrowserIdsStrict(): string[] {
    const ids: string[] = []
    for (const w of this.registry.workspaces) {
      const state =
        this.hydrated.get(w.id)?.state ?? loadWorkspaceStateStrict(this.baseDir, w.id)
      for (const n of state.nodes) {
        if (n.kind === 'browser') ids.push(n.id)
      }
    }
    return ids
  }

  /** Apply a transform to any workspace: active mutates, inactive patches disk. */
  private patchWorkspace(id: string, fn: (s: WorkspaceState) => WorkspaceState): void {
    const session = this.hydrated.get(id)
    if (session) {
      this.mutateIn(id, fn(session.state))
      return
    }
    const next = fn(this.stateOf(id))
    this.forgetParked(id)
    saveWorkspaceState(this.baseDir, id, next)
    // The scoped change signal must NOT depend on residency. A workspace
    // patched while nobody holds it in memory has still changed, and a phone
    // reading its slug is entitled to know — silence has to mean "nothing
    // happened here", never "this stream is dead" (marketplace §11).
    this.emit('workspace-change', { workspaceId: id, state: next })
  }

  /** Workspace metas with the active one first (cheapest, freshest lookup). */
  private metasActiveFirst(): WorkspaceMeta[] {
    return [...this.registry.workspaces].sort((a, b) =>
      this.hydrated.has(a.id) === this.hydrated.has(b.id) ? 0 : this.hydrated.has(a.id) ? -1 : 1
    )
  }

  /** Every terminal across ALL workspaces (codex bind exclusion scans). */
  terminalsAcross(): TerminalNodeData[] {
    return this.metasActiveFirst().flatMap((m) =>
      this.stateOf(m.id).nodes.filter((n): n is TerminalNodeData => n.kind === 'terminal')
    )
  }

  /** Node lookup across EVERY workspace, not just the active canvas. */
  nodeAcrossWorkspaces(id: string): WorkspaceNodeHit | undefined {
    const hit = this.nodesAcross().get(id)
    return hit === undefined ? undefined : { ...hit }
  }

  /** The index behind it, rebuilt only when a canvas, the registry or a parked file moved. */
  private nodesAcross(): ReadonlyMap<string, WorkspaceNodeHit> {
    const held = this.across
    if (held !== null && held.registry === this.registry && performance.now() < held.until) return held.nodes
    const metas = this.metasActiveFirst()
    const states = new Map(metas.map((meta) => [meta.id, this.stateOf(meta.id)]))
    const same =
      held !== null && held.registry === this.registry && [...states].every(([id, state]) => held.states.get(id) === state)
    const nodes = same ? held.nodes : indexNodes(metas, states)
    // With no recheck window every lookup looks at the files again, as it always did.
    this.across = { registry: this.registry, until: performance.now() + this.parkedRecheckMs, states, nodes }
    return nodes
  }

  /**
   * The workspace that OWNS a node, across every workspace.
   *
   * The CLI's resolver. A `cookrew` command arrives from inside a pane, so the
   * caller's terminal id already says which workspace the command is about —
   * the process never has to consult what anyone is looking at. That is the
   * whole reason the CLI socket can stay global while its scope goes
   * per-session (marketplace-architecture §11).
   */
  ownerOf(nodeId: string): string | undefined {
    return this.nodeAcrossWorkspaces(nodeId)?.workspaceId
  }

  workspaceOf(nodeId: string): WorkspaceMeta | undefined {
    const hit = this.nodeAcrossWorkspaces(nodeId)
    return hit ? this.registry.workspaces.find((w) => w.id === hit.workspaceId) : undefined
  }

  /**
   * connectedTo across every workspace: unions edges mentioning the id from
   * all workspace states and resolves endpoints globally. Mirror edges left
   * dangling by a deletion in the other workspace are filtered at read time.
   */
  connectedToAcross(id: string): WorkspaceNodeHit[] {
    const states = this.metasActiveFirst().map((m) => ({ id: m.id, state: this.stateOf(m.id) }))
    const resolve = (nid: string): WorkspaceNodeHit | undefined => {
      for (const s of states) {
        const node = s.state.nodes.find((n) => n.id === nid)
        if (node) return { node, workspaceId: s.id }
      }
      return undefined
    }
    const seen = new Set<string>()
    const hits: WorkspaceNodeHit[] = []
    for (const s of states) {
      for (const c of s.state.connections) {
        if (c.a !== id && c.b !== id) continue
        const otherId = c.a === id ? c.b : c.a
        if (seen.has(otherId)) continue
        seen.add(otherId)
        const hit = resolve(otherId)
        if (hit) hits.push(hit)
      }
    }
    return hits
  }

  /** Connect two nodes wherever they live; cross-workspace edges get mirrored. */
  connectAcross(aId: string, bId: string): Connection {
    const a = this.nodeAcrossWorkspaces(aId)
    const b = this.nodeAcrossWorkspaces(bId)
    if (!a || !b) throw new Error('Cannot connect: node not found in any workspace')
    if (a.workspaceId === this.here && b.workspaceId === this.here) {
      return this.connect(aId, bId)
    }
    const matches = (c: Connection): boolean =>
      (c.a === aId && c.b === bId) || (c.a === bId && c.b === aId)
    const existing =
      this.stateOf(a.workspaceId).connections.find(matches) ??
      this.stateOf(b.workspaceId).connections.find(matches)
    const conn = existing ?? { id: randomUUID(), a: aId, b: bId }
    for (const wsId of new Set([a.workspaceId, b.workspaceId])) {
      this.patchWorkspace(wsId, (s) =>
        s.connections.some(matches) ? s : { ...s, connections: [...s.connections, conn] }
      )
    }
    // ONE event per logical edge — the mirror write is the same connection.
    if (!existing) {
      this.emitOp(
        'connection.made',
        conn.id,
        `${a.node.name} ↔ ${b.node.name}`,
        a.workspaceId
      )
    }
    return conn
  }

  /** addNode into any workspace; unique-named within THAT workspace. */
  addNodeToWorkspace(workspaceId: string, node: CanvasNode): CanvasNode {
    if (workspaceId === this.here) return this.addNode(node)
    if (!this.registry.workspaces.some((w) => w.id === workspaceId)) {
      throw new Error(`Workspace '${workspaceId}' not found`)
    }
    const state = this.stateOf(workspaceId)
    const upgraded = upgradeNode(node)
    const named: CanvasNode = {
      ...upgraded,
      name: uniqueName(upgraded.name, state.nodes.map((n) => n.name))
    }
    // Residency-aware: a workspace held in memory must be patched THERE, or
    // its next flush writes the pre-add state straight back over this one.
    this.patchWorkspace(workspaceId, (current) => ({
      ...current,
      nodes: [...current.nodes, named]
    }))
    if (named.kind === 'note') void this.persistNoteFile(named, workspaceId)
    this.emitOp(
      this.createdType(named.kind),
      named.id,
      named.name,
      workspaceId,
      named.kind === 'terminal' ? (named as TerminalNodeData).preset : undefined
    )
    return named
  }

  /**
   * Append one copied team to a workspace in ONE state mutation. Unlike the
   * ordinary add/connect APIs this deliberately emits no per-item operation
   * events: the paste boundary owns one `team.copied` / `team.moved` summary.
   *
   * `copyTeam` only passes cables whose endpoints are in `nodes`, so no edge
   * mirroring or cross-workspace lookup is needed here. Names are still made
   * unique sequentially, exactly as N calls to addNodeToWorkspace would be.
   */
  appendTeamToWorkspace(
    workspaceId: string,
    nodes: CanvasNode[],
    connections: Connection[]
  ): CanvasNode[] {
    if (!this.registry.workspaces.some((w) => w.id === workspaceId)) {
      throw new Error(`Workspace '${workspaceId}' not found`)
    }
    let added: CanvasNode[] = []
    this.patchWorkspace(workspaceId, (current) => {
      const names = current.nodes.map((n) => n.name)
      added = nodes.map((node) => {
        const upgraded = upgradeNode(node)
        const named = { ...upgraded, name: uniqueName(upgraded.name, names) } as CanvasNode
        names.push(named.name)
        return named
      })
      const addedIds = new Set(added.map((node) => node.id))
      const innerConnections = connections.filter(
        (connection) => addedIds.has(connection.a) && addedIds.has(connection.b)
      )
      return {
        ...current,
        nodes: [...current.nodes, ...added],
        connections: [...current.connections, ...innerConnections]
      }
    })

    // Preserve addNode's note-file side effect on the active workspace. The
    // JSON state is already durable; these mirrors remain best-effort async.
    for (const node of added) {
      if (node.kind === 'note') void this.persistNoteFile(node, workspaceId)
    }
    return added
  }

  /**
   * Remove nodes (and their local cables) from ONE workspace's state in a
   * single patch — the cut/paste flow owns the lifecycle: no recoverable
   * capture (the content lives on in the paste), no per-node events (the
   * caller records one team.moved summary), and no cross-workspace lookup
   * (identity-moved nodes exist in the TARGET under the same id).
   */
  removeNodesFromWorkspace(workspaceId: string, ids: string[]): void {
    const gone = new Set(ids)
    this.patchWorkspace(workspaceId, (s) => ({
      ...s,
      nodes: s.nodes.filter((n) => !gone.has(n.id)),
      connections: s.connections.filter((c) => !gone.has(c.a) && !gone.has(c.b))
    }))
  }

  /** Remove a node (and its local edges) from its OWNING workspace. */
  removeNodeAcross(id: string): void {
    const hit = this.nodeAcrossWorkspaces(id)
    if (!hit) return
    // Active-workspace removals route through removeNode so the op event
    // (and any kind-specific cleanup) is emitted exactly once.
    if (hit.workspaceId === this.here) {
      this.removeNode(id)
      return
    }
    this.captureRecoverable(hit.node, hit.workspaceId)
    this.patchWorkspace(hit.workspaceId, (s) => ({
      ...s,
      nodes: s.nodes.filter((n) => n.id !== id),
      connections: s.connections.filter((c) => c.a !== id && c.b !== id)
    }))
    if (hit.node.kind === 'note') this.forgetNoteFile(hit.node.id, hit.workspaceId)
    this.emitOp(this.removedType(hit.node.kind), hit.node.id, hit.node.name, hit.workspaceId)
  }

  // ---- mutations ----

  /**
   * Place a node, in a NAMED workspace rather than whichever one is on screen.
   *
   * The default is the focused workspace, which is right for everything the
   * canvas itself does: a person dragging a card out means the canvas they are
   * looking at. It is WRONG for anything acting on behalf of a node — a CLI
   * call from an agent's terminal, most of all. The owner switched to
   * Playground to do something else and every card an agent made from a
   * Cookrew Dev terminal landed there, connected by an edge that reached
   * across two workspaces; reads and writes by name then resolved to whichever
   * copy the caller happened to find, which reads as a store that accepts a
   * write and forgets it.
   *
   * So a caller that knows whose canvas it is acting on says so, and the
   * uniqueness check, the file on disk and the event all follow the node
   * instead of the window.
   */
  addNode(node: CanvasNode, workspaceId: string = this.here): CanvasNode {
    const state = this.stateOf(workspaceId)
    const upgraded = upgradeNode(node)
    const named: CanvasNode = {
      ...upgraded,
      name: uniqueName(upgraded.name, state.nodes.map((n) => n.name))
    }
    this.mutateIn(workspaceId, { ...state, nodes: [...state.nodes, named] })
    if (named.kind === 'note') void this.persistNoteFile(named, workspaceId)
    this.emitOp(
      this.createdType(named.kind),
      named.id,
      named.name,
      workspaceId,
      named.kind === 'terminal' ? (named as TerminalNodeData).preset : undefined
    )
    return named
  }

  /**
   * Externally-patchable fields per node kind (SECURITY: the renderer IPC
   * and the UNAUTHENTICATED mobile node-update endpoint route through
   * updateNode — session bindings, commands and orch flags must never be
   * plantable from there; internal main-process code uses updateNodeUnsafe).
   */
  private static readonly PATCHABLE: Record<CanvasNode['kind'], ReadonlySet<string>> = {
    terminal: new Set(['name', 'position', 'size', 'role', 'brief']),
    note: new Set(['name', 'customName', 'content', 'locked', 'pinned', 'position', 'size']),
    browser: new Set(['name', 'url', 'tabs', 'activeTabId', 'pinned', 'position', 'size'])
  }

  /** Allow-listed update — the only mutation surface exposed to IPC/mobile. */
  updateNode(id: string, patch: Partial<CanvasNode>): CanvasNode | undefined {
    // Any canvas, not only the one on screen: `cookrew rename` and Sous name
    // cards of background workspaces, and a focused-only lookup answered
    // "renamed" while nothing changed. updateNodeUnsafe falls through.
    const node = this.node(id) ?? this.nodeAcrossWorkspaces(id)?.node
    if (!node) return undefined
    const allowed = WorkspaceStore.PATCHABLE[node.kind]
    const safe = Object.fromEntries(
      Object.entries(patch).filter(([key]) => allowed.has(key))
    ) as Partial<CanvasNode>
    return this.updateNodeUnsafe(id, safe)
  }

  /**
   * Full-field update for MAIN-PROCESS internals (spawn binds, cwd moves).
   *
   * Falls through to the owning workspace when the node is not on the focused
   * canvas. The async harness binds — session rebind after a fork, codex/pi
   * binding, cwd moves — are keyed by TERMINAL ID alone and land whenever the
   * probe resolves, which with sessions resident can be long after focus moved
   * on. Matching against the focused canvas only would drop those patches
   * silently, and a dropped session rebind is the exact-context failure the
   * recover gate exists to catch.
   */
  updateNodeUnsafe(id: string, patch: Partial<CanvasNode>): CanvasNode | undefined {
    let updated: CanvasNode | undefined
    let before: CanvasNode | undefined
    const nodes = this.focusedState.nodes.map((n) => {
      if (n.id !== id) return n
      before = n
      updated = { ...n, ...patch } as CanvasNode
      return updated
    })
    if (!updated || !before) return this.updateNodeAcrossWorkspacesUnsafe(id, patch)
    this.mutate({ ...this.focusedState, nodes })
    if (updated.kind === 'note') void this.persistNoteFile(updated)
    this.noteWordsChanged(before, updated, this.here)
    this.spillLineage(updated, patch)
    return updated
  }

  /**
   * A NOTE'S WORDS CHANGED: one `note.updated`, by whoever the op context says
   * (an agent's `cookrew note write`, the owner's own edit). The HITL bar and
   * the notifications read the log (plan docs/hitl-cross-workspace-2026-11-15);
   * a move, a resize or a rename is not a change of words.
   */
  private noteWordsChanged(before: CanvasNode, after: CanvasNode, workspaceId: string): void {
    if (before.kind !== 'note' || after.kind !== 'note' || before.content === after.content) return
    this.emitOp('note.updated', after.id, after.name, workspaceId)
  }

  /**
   * THE SINGLE WRITER for the durable lineage.
   *
   * Every path that binds or rebinds a Claude session lands here — spawn
   * resolve, rotation commit, restore, fork adoption — so the durable record
   * is written once, in one place, instead of at each call site that
   * remembers to. 2026-09-06: the lineage lived only in the node payload and
   * was capped at 20; the card at the cap was one rebind away from an
   * unreachable transcript, and every future writer that forgets to spill
   * would reopen that hole. A patch that changes nothing appends nothing
   * (mergeSpill is idempotent), and a failed write is reported by the spill,
   * never thrown into a rebind.
   */
  private spillLineage(updated: CanvasNode, patch: Partial<CanvasNode>): void {
    if (updated.kind !== 'terminal') return
    if (!('claudeSessionId' in patch) && !('sessionLineage' in patch)) return
    recordLineageIds(updated.id, lineageIdsOf(updated as TerminalNodeData))
  }

  /**
   * Patch a node wherever it lives — a background workspace's agent rotates
   * its session too, and the rebind must land on the persisted state the
   * next switch will load, not silently miss because the canvas looks away.
   */
  updateNodeAcrossWorkspacesUnsafe(
    id: string,
    patch: Partial<CanvasNode>
  ): CanvasNode | undefined {
    const hit = this.nodeAcrossWorkspaces(id)
    if (!hit) return undefined
    if (hit.workspaceId === this.here) return this.updateNodeUnsafe(id, patch)
    let updated: CanvasNode | undefined
    this.patchWorkspace(hit.workspaceId, (state) => ({
      ...state,
      nodes: state.nodes.map((node) => {
        if (node.id !== id) return node
        updated = { ...node, ...patch } as CanvasNode
        return updated
      })
    }))
    if (updated?.kind === 'note') void this.persistNoteFile(updated, hit.workspaceId)
    if (updated) this.noteWordsChanged(hit.node, updated, hit.workspaceId)
    if (updated) this.spillLineage(updated, patch)
    return updated
  }

  removeNode(id: string): void {
    const node = this.node(id)
    if (node) this.captureRecoverable(node, this.here)
    this.mutate({
      ...this.focusedState,
      nodes: this.focusedState.nodes.filter((n) => n.id !== id),
      connections: this.focusedState.connections.filter((c) => c.a !== id && c.b !== id)
    })
    if (node?.kind === 'note') this.forgetNoteFile(node.id, this.here)
    if (node) this.emitOp(this.removedType(node.kind), node.id, node.name, this.here)
  }

  /**
   * Two agents of a workspace swap places in its crew (shared/crew-slots.ts; owner, 2026-12-05:
   * one arrangement on every view). Done here, on the machine, from the swaps as they stand, so
   * two views swapping at once both land. Null when either is not an agent of that workspace.
   */
  swapCrew(workspaceId: string, aId: string, bId: string): Record<string, string> | null {
    if (!this.registry.workspaces.some((w) => w.id === workspaceId) || aId === bId) return null
    const agents = new Set(this.stateOf(workspaceId).nodes.filter((n) => n.kind === 'terminal').map((n) => n.id))
    if (!agents.has(aId) || !agents.has(bId)) return null
    let slots: Record<string, string> = {}
    this.patchWorkspace(workspaceId, (state) => {
      slots = slotsAmong(swapped(state.crewSlots ?? {}, aId, bId), agents)
      const { crewSlots: _old, ...rest } = state
      return Object.keys(slots).length > 0 ? { ...rest, crewSlots: slots } : rest
    })
    return slots
  }

  connect(aId: string, bId: string): Connection {
    const existing = this.focusedState.connections.find(
      (c) => (c.a === aId && c.b === bId) || (c.a === bId && c.b === aId)
    )
    if (existing) return existing
    const conn: Connection = { id: randomUUID(), a: aId, b: bId }
    this.mutate({ ...this.focusedState, connections: [...this.focusedState.connections, conn] })
    this.emitOp(
      'connection.made',
      conn.id,
      `${this.node(aId)?.name ?? aId} ↔ ${this.node(bId)?.name ?? bId}`,
      this.here
    )
    return conn
  }

  disconnect(connectionId: string): void {
    this.mutate({
      ...this.focusedState,
      connections: this.focusedState.connections.filter((c) => c.id !== connectionId)
    })
    this.emitOp('connection.removed', connectionId, '', this.here)
  }

  // ---- notes ----

  createNote(
    partial: Omit<NoteNodeData, 'kind' | 'id' | 'name'>,
    workspaceId: string = this.here
  ): NoteNodeData {
    const name = uniqueName(
      noteNameFromContent(partial.content),
      this.stateOf(workspaceId).nodes.map((n) => n.name)
    )
    const note: NoteNodeData = { kind: 'note', id: randomUUID(), name, ...partial }
    return this.addNode(note, workspaceId) as NoteNodeData
  }

  /** Write note content; renames the note when it has no custom name. */
  writeNote(id: string, content: string): NoteNodeData | undefined {
    // Any canvas, as updateNode: the owner looking elsewhere is no reason to drop the words.
    const note = this.node(id) ?? this.nodeAcrossWorkspaces(id)?.node
    if (!note || note.kind !== 'note') return undefined
    // AGAINST ITS OWN CANVAS, not the one on screen. A note written from an
    // agent's terminal while the owner is looking elsewhere would otherwise be
    // renamed to avoid collisions it does not have, and keep one it does.
    const siblings = this.stateOf(this.ownerOf(id) ?? this.here).nodes
    const name = note.customName || note.name === legacyNoteName(content)
      ? note.name
      : uniqueName(
          noteNameFromContent(content),
          siblings.filter((n) => n.id !== id).map((n) => n.name)
        )
    return this.updateNode(id, { content, name }) as NoteNodeData
  }

  /**
   * One note's file work, in the order it was asked for. Writes are background
   * work, so a delete that did not queue behind them could finish first and the
   * write would put the words back on disk.
   */
  private queueNoteFile(id: string, work: () => Promise<void>): Promise<void> {
    const next = (this.noteFiles.get(id) ?? Promise.resolve())
      .then(work)
      .catch((error) => console.error('Failed to update note file:', error))
      .finally(() => {
        if (this.noteFiles.get(id) === next) this.noteFiles.delete(id)
      })
    this.noteFiles.set(id, next)
    return next
  }

  /** Every queued .md mirror written (or given up): whoever deletes the folder waits on this, or a late mkdir refills it. */
  async noteFilesSettled(): Promise<void> {
    while (this.noteFiles.size > 0) await Promise.all([...this.noteFiles.values()])
  }

  private persistNoteFile(note: NoteNodeData, workspaceId = this.here): Promise<void> {
    const dir = this.notesDirOf(workspaceId)
    return this.queueNoteFile(note.id, async () => {
      await fs.mkdir(dir, PRIVATE_DIR)
      await fs.writeFile(path.join(dir, `${note.id}.md`), note.content, PRIVATE_FILE)
    })
  }

  /**
   * THE FILE GOES WITH THE CARD (box user test 2, bug 12). The dialog promises
   * the text is gone, and someone deleting a note to remove something sensitive
   * is relying on that being true of the disk as well as the screen.
   */
  private forgetNoteFile(id: string, workspaceId: string): void {
    const file = path.join(this.notesDirOf(workspaceId), `${id}.md`)
    void this.queueNoteFile(id, () => fs.rm(file, { force: true }))
  }
}

// ---- persistence ----

function workspaceFile(base: string, id: string): string {
  return path.join(workspacesDir(base), id, 'workspace.json')
}

/**
 * Give every workspace a slug, minting for any that predate step 3.
 *
 * Backfill happens in REGISTRY ORDER so it is deterministic: the same set of
 * workspaces always produces the same slugs, and an older workspace keeps the
 * unsuffixed one rather than losing it to whichever loaded first. Once minted a
 * slug is frozen — slugFor returns an existing one untouched.
 */
function withSlugs(registry: Registry): Registry {
  const taken: string[] = registry.workspaces.map((w) => w.slug).filter((s): s is string => !!s)
  const workspaces = registry.workspaces.map((meta) => {
    if (meta.slug) return meta
    const slug = slugFor(meta, taken)
    taken.push(slug)
    return { ...meta, slug }
  })
  return { ...registry, workspaces }
}

/** The meta with this brief, or without one when it is blank. */
function withBrief(meta: WorkspaceMeta, brief: string): WorkspaceMeta {
  const { brief: _previous, ...rest } = meta
  return brief ? { ...rest, brief } : rest
}

function loadRegistry(base: string, seed?: WorkspaceStoreOptions['seed']): Registry {
  try {
    if (existsSync(registryFile(base))) {
      const raw = JSON.parse(readFileSync(registryFile(base), 'utf8')) as Registry
      if (raw.workspaces?.length > 0) {
        // Normalize legacy metas (no dirs) to the multi-dir shape.
        const workspaces = raw.workspaces.map((w) => {
          const dirs = normalizeDirs({ dir: w.dir, dirs: w.dirs })
          const finalDirs = dirs.length > 0 ? dirs : [homedir()]
          // A hand-edited brief that fails the check is dropped, not trusted.
          const brief = checkBrief(w.brief)
          return withBrief({ ...w, dir: finalDirs[0], dirs: finalDirs }, brief.ok ? brief.brief : '')
        })
        return { ...raw, workspaces }
      }
    }
  } catch (error) {
    console.error('Failed to load registry:', error)
  }
  return migrateOrSeed(base, seed)
}

/** Build the first registry: adopt a legacy single-workspace, or start fresh (in `seed`, when given). */
function migrateOrSeed(base: string, seed?: WorkspaceStoreOptions['seed']): Registry {
  const id = randomUUID()
  mkdirSync(path.join(workspacesDir(base), id), PRIVATE_DIR)

  if (existsSync(legacyWorkspaceFile(base))) {
    try {
      const legacy = JSON.parse(readFileSync(legacyWorkspaceFile(base), 'utf8')) as WorkspaceState
      saveWorkspaceState(base, id, legacy)
      // Move the old flat notes dir into the workspace so note files resolve.
      if (existsSync(legacyNotesDir(base)) && !existsSync(path.join(workspacesDir(base), id, 'notes'))) {
        renameSync(legacyNotesDir(base), path.join(workspacesDir(base), id, 'notes'))
      }
      renameSync(legacyWorkspaceFile(base), `${legacyWorkspaceFile(base)}.migrated`)
      const dir = legacy.dir || homedir()
      const dirs = normalizeDirs({ dir, dirs: legacy.dirs })
      const meta: WorkspaceMeta = { id, name: legacy.name || 'My Workspace', dir, dirs, icon: '🗂' }
      const registry: Registry = { workspaces: [meta], activeId: id }
      saveRegistry(base, registry)
      return registry
    } catch (error) {
      console.error('Legacy migration failed, seeding fresh:', error)
    }
  }

  const dir = seed?.dir ?? homedir()
  // A seed's folder may not be there yet: the workspace's one folder is made with it.
  // Not made: the workspace is still the seed's (the boot makes the folder again and says why it cannot).
  if (seed) {
    try {
      mkdirSync(dir, { recursive: true })
    } catch (error) {
      console.error('The seed workspace folder could not be made:', error instanceof Error ? error.message : 'unknown')
    }
  }
  const meta: WorkspaceMeta = { id, name: seed?.name ?? 'My Workspace', dir, dirs: [dir], icon: '🗂' }
  saveWorkspaceState(base, id, { name: meta.name, dir, dirs: [dir], nodes: [], connections: [] })
  const registry: Registry = { workspaces: [meta], activeId: id }
  saveRegistry(base, registry)
  return registry
}

/**
 * Normalize a persisted (possibly legacy) workspace state to the multi-dir
 * shape: dirs[] is filled from dir/dirs, dir === dirs[0], and every terminal
 * cwd is pinned to a workspace dir (stray cwds snap to primary).
 */
function normalizeState(state: WorkspaceState): WorkspaceState {
  const dirs = normalizeDirs({ dir: state.dir, dirs: state.dirs })
  const finalDirs = dirs.length > 0 ? dirs : [homedir()]
  const primary = finalDirs[0]
  const nodes = state.nodes.map(upgradeNode).map((n) =>
    n.kind === 'terminal' && !finalDirs.includes(n.cwd) ? { ...n, cwd: primary } : n
  )
  return { ...state, dir: primary, dirs: finalDirs, nodes }
}

function loadWorkspaceState(base: string, id: string): WorkspaceState {
  try {
    const file = workspaceFile(base, id)
    if (existsSync(file)) {
      const text = readFileSync(file, 'utf8')
      // What was read is what is on disk: a flush of the same canvas later
      // has nothing to write (saveWorkspaceState).
      onDisk.set(id, digest(text))
      const state = JSON.parse(text) as WorkspaceState
      return normalizeState(state)
    }
  } catch (error) {
    console.error('Failed to load workspace state:', error)
  }
  const dir = homedir()
  return { name: 'Workspace', dir, dirs: [dir], nodes: [], connections: [] }
}

/** Like loadWorkspaceState but PROPAGATES load failures (orphan reaper). */
function loadWorkspaceStateStrict(base: string, id: string): WorkspaceState {
  const file = workspaceFile(base, id)
  if (!existsSync(file)) {
    const dir = homedir()
    return { name: 'Workspace', dir, dirs: [dir], nodes: [], connections: [] }
  }
  return normalizeState(JSON.parse(readFileSync(file, 'utf8')) as WorkspaceState)
}

/**
 * WHAT IS ON DISK, by content. A switch flushes the canvas it leaves and the
 * app's quit flushes every resident one, whether or not anything changed —
 * and on the Cookrew Dev canvas that is a 1 MB synchronous write of bytes
 * already there, inside the switch the user is waiting on (workspace.switched
 * p50 89 ms, p95 326 ms). The digest of the last text written (or read) per
 * workspace lets an unchanged canvas cost a stringify and a hash, not a write.
 */
const onDisk = new Map<string, string>()
const digest = (text: string): string => createHash('sha1').update(text).digest('base64url')

/** First hit wins, in the order the metas come: the resident canvases, then the parked ones. */
function indexNodes(
  metas: readonly WorkspaceMeta[],
  states: ReadonlyMap<string, WorkspaceState>
): ReadonlyMap<string, WorkspaceNodeHit> {
  const nodes = new Map<string, WorkspaceNodeHit>()
  for (const { id } of metas) {
    for (const node of states.get(id)?.nodes ?? []) if (!nodes.has(node.id)) nodes.set(node.id, { node, workspaceId: id })
  }
  return nodes
}

function saveWorkspaceState(base: string, id: string, state: WorkspaceState): void {
  try {
    const text = JSON.stringify(state, null, 2)
    const tag = digest(text)
    if (onDisk.get(id) === tag) return
    mkdirSync(path.join(workspacesDir(base), id), PRIVATE_DIR)
    writeFileSync(workspaceFile(base, id), text, PRIVATE_FILE)
    onDisk.set(id, tag)
  } catch (error) {
    console.error('Failed to save workspace state:', error)
  }
}

function saveRegistry(base: string, registry: Registry): void {
  try {
    mkdirSync(base, PRIVATE_DIR)
    writeFileSync(registryFile(base), JSON.stringify(registry, null, 2), PRIVATE_FILE)
  } catch (error) {
    console.error('Failed to save registry:', error)
  }
}
