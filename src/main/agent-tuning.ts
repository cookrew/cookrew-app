// Reading and turning an agent's two dials (shared/agent-tuning) — the main
// half: the session file is the readout; the control is a line typed into the
// PTY, or for a harness whose dials are launch flags (claude) a restart in
// place on the new command (agent-relaunch.ts).
//
// Nothing here knows about Electron. The PTY table and the node store arrive
// as two functions, so the whole path — refuse mid-turn, type one line,
// remember the ask, read it back off the record — is exercisable in a test
// with a temp directory and a fake pane.

import { statSync } from 'node:fs'
import {
  inputRefusal,
  isTuneKnob,
  tuneValueOk,
  type AgentTuning,
  type AgentTuningState,
  type HarnessTuning,
  type TuneAsk,
  type TuneKnob,
} from '../shared/agent-tuning'
import { launchOffer } from '../shared/launch-tune'
import type { TerminalNodeData } from '../shared/model'
import type { RelaunchVerdict } from './agent-relaunch'
import { launchPick, type LaunchPatch } from './claude-model-route'
import { harnessFor, type HarnessWatchOptions } from './harness'
import { keptDialsText, readKeptDials, writeKeptDials, type KeptDial } from './kept-dials'
import { APPEND_OVERLAP, mergedOver, scanTail, scanWindow } from './tuning-scan'

export type { RelaunchVerdict } from './agent-relaunch'

/** Dial turns remembered per terminal — enough to cover both knobs, twice. */
const ASKS_KEPT = 4

/**
 * The least a readout needs. NOT a canvas node: the per-card tag is drawn for
 * the whole roster, including workspaces that are not open, and there the
 * subject comes from the durable agent registry — one id, one command, one
 * cwd, one session ref.
 */
export interface TuningSubject {
  id: string
  command: string
  cwd: string
  /**
   * The harness's session reference. A canvas node keeps it in a per-harness
   * field (claudeSessionId, codexSessionRef, …); the registry keeps it in one
   * field. subjectOf() does that translation so nothing downstream repeats it.
   */
  sessionRef?: string | null
}

export function subjectOf(node: TerminalNodeData): TuningSubject {
  const harness = harnessFor(node.command)
  const ref = harness ? node[harness.sessionField] : null
  return {
    id: node.id,
    command: node.command,
    cwd: node.cwd,
    sessionRef: typeof ref === 'string' ? ref : null
  }
}

/** The session file holding this subject's dials, or null. */
function tuningFile(subject: TuningSubject, options: HarnessWatchOptions): string | null {
  const harness = harnessFor(subject.command)
  if (!harness?.tuning || !harness.watchFile) return null
  // WatchSubject is exactly {id, cwd, <sessionField>}: the resolvers read
  // nothing else, which is why the type was narrowed to say so.
  return harness.watchFile(
    { id: subject.id, cwd: subject.cwd, [harness.sessionField]: subject.sessionRef ?? null },
    options
  )
}

/**
 * The dials as the harness last recorded them, or null when nothing is
 * readable: no harness, no session bound yet, no file, no record in the tail.
 * Every one of those is "not known", and the card says nothing rather than
 * defaulting to a value the agent might not be running on.
 */
export function readTuning(
  subject: TuningSubject,
  options: HarnessWatchOptions = {}
): AgentTuning | null {
  const harness = harnessFor(subject.command)
  const file = tuningFile(subject, options)
  if (file === null || !harness?.tuning) return null
  return scanTail(file, harness.tuning)
}

/**
 * The escalating cold read, exposed so the widening rule can be tested with a
 * harness of the test's own making — the real ones are resolved from a launch
 * command, which is the wrong axis to vary here.
 */
export function scanSessionFile(file: string, tuning: HarnessTuning): AgentTuning | null {
  return scanTail(file, tuning)
}

/**
 * The readout for every card at once, without reading every file every time.
 *
 * A canvas holds dozens of agents and the tag is drawn on all of them, so the
 * question "what is this one running on?" is asked far more often than the
 * answer changes. A session file that has not grown cannot have a new last
 * record, so size+mtime gate the read: unchanged files cost one stat, and the
 * parse happens only where a turn actually landed.
 */
interface CachedRead {
  file: string
  size: number
  mtimeMs: number
  ino: number
  tuning: AgentTuning | null
}

/** How long after a reading changed the readings are kept for the next start (kept-dials.ts). */
export const DIALS_SAVE_MS = 10_000

/**
 * And how long after a file only grew, saying the same. A running agent's file
 * grows several times a second and each time is another stat to keep, so kept
 * at once the disk would be written every ten seconds for as long as anything
 * runs. Kept this far behind, a start reads of such a file what it gained
 * since: a reading is only ever taken by the stat it carries.
 */
export const DIALS_GROWN_SAVE_MS = 5 * 60_000

export interface TuningCacheOptions {
  /** Where the readings are kept between starts (kept-dials.ts). Absent: nowhere, and a start reads every session file. */
  keptFile?: string
  /** The readers' digest the kept file must carry; this build's by default. */
  readers?: string
  /** DIALS_SAVE_MS, for a test. */
  saveMs?: number
  /** DIALS_GROWN_SAVE_MS, for a test. */
  grownSaveMs?: number
}

const sameDials = (a: AgentTuning | null, b: AgentTuning | null): boolean =>
  a === b || (a !== null && b !== null && a.model === b.model && a.effort === b.effort)

export class TuningCache {
  private held = new Map<string, CachedRead>()
  /** What the last run kept, each reading taken once its card is asked about. Null until read. */
  private kept: Map<string, KeptDial> | null = null
  private saving: ReturnType<typeof setTimeout> | null = null
  /** When the pending save is due, epoch ms. */
  private savingAt = 0

  constructor(private readonly options: TuningCacheOptions = {}) {}

  of(subject: TuningSubject, options: HarnessWatchOptions = {}): AgentTuning | null {
    const harness = harnessFor(subject.command)
    const file = tuningFile(subject, options)
    if (file === null || !harness?.tuning) return null
    let stamp: { size: number; mtimeMs: number; ino: number }
    try {
      const stat = statSync(file)
      stamp = { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino }
    } catch {
      return null
    }
    const prior = this.held.get(subject.id) ?? this.keptOf(subject.id, file, stamp.ino)
    if (
      prior !== undefined &&
      prior.file === file &&
      prior.size === stamp.size &&
      prior.mtimeMs === stamp.mtimeMs
    ) {
      if (!this.held.has(subject.id)) this.held.set(subject.id, prior)
      return prior.tuning
    }
    // THE FILE ONLY GROWS, SO FOLLOW IT FORWARD.
    //
    // A session file that has grown can only have gained records at the end,
    // so a warm read scans the APPENDED bytes and nothing else. That is what
    // keeps an active agent cheap: without it, a codex card mid-turn would
    // re-escalate through megabytes on every single append.
    //
    // Finding nothing in the new bytes is NOT "unknown" — it means no new
    // stamp has been written, so the reading we already have is still what the
    // agent is running on. Only a NEWER record replaces it. (Same reasoning
    // the harness registry's own rollout notes give for a byte-offset cursor.)
    const grew = prior !== undefined && prior.file === file && stamp.size >= prior.size
    const tuning = grew
      ? mergedOver(
          prior.tuning,
          scanWindow(file, harness.tuning, Math.max(0, prior.size - APPEND_OVERLAP))
        )
      : scanTail(file, harness.tuning)
    this.held.set(subject.id, { file, ...stamp, tuning })
    this.saveSoon(grew && sameDials(prior.tuning, tuning) ? (this.options.grownSaveMs ?? DIALS_GROWN_SAVE_MS) : undefined)
    return tuning
  }

  /**
   * The last run's reading of this card, once: taken as this run's own when it
   * was read from this very file (the same name and inode; another file under
   * the name is read cold), and then held to the rules above.
   */
  private keptOf(terminalId: string, file: string, ino: number): CachedRead | undefined {
    if (this.kept === null) this.kept = this.options.keptFile ? readKeptDials(this.options.keptFile, this.options.readers) : new Map()
    const kept = this.kept.get(terminalId)
    this.kept.delete(terminalId)
    return kept !== undefined && kept.file === file && kept.ino === ino ? kept : undefined
  }

  forget(terminalId: string): void {
    const held = this.held.delete(terminalId)
    if (this.kept?.delete(terminalId) || held) this.saveSoon()
  }

  /**
   * Every card has been asked about (fleetTuning): what the last run kept of
   * any other is of a card that is no more, and is not kept on.
   */
  settle(): void {
    if (!this.kept?.size) return
    this.kept.clear()
    this.saveSoon()
  }

  /** Keep the readings `ms` from now, or sooner where a save is already due sooner. */
  private saveSoon(ms: number = this.options.saveMs ?? DIALS_SAVE_MS): void {
    if (!this.options.keptFile) return
    const at = Date.now() + ms
    if (this.saving !== null && this.savingAt <= at) return
    if (this.saving !== null) clearTimeout(this.saving)
    this.savingAt = at
    this.saving = setTimeout(() => {
      this.saving = null
      void this.save()
    }, ms)
    this.saving.unref?.()
  }

  /**
   * Keep the readings for the next start: this run's, and the last run's of
   * the cards nobody asked about yet. Never throws: readings that cannot be
   * kept are a next start that reads the session files.
   */
  async save(): Promise<void> {
    if (!this.options.keptFile) return
    try {
      await writeKeptDials(this.options.keptFile, keptDialsText(new Map([...(this.kept ?? []), ...this.held]), this.options.readers))
    } catch (error) {
      console.error('Failed to keep the dials:', error)
    }
  }
}

/** What the whole-fleet read needs of a registry entry. */
export type TuningEntry = Pick<TuningSubject, 'id' | 'command' | 'cwd' | 'sessionRef'>

/**
 * The dials of every agent with a card, on whichever canvas. The registry never
 * forgets an agent (1,475 on the owner's Mac, 224 with a card), and a dial is
 * only ever drawn on a card, so the rest are not read.
 */
export function fleetTuning(
  entries: readonly TuningEntry[],
  cache: TuningCache,
  hasCard: (terminalId: string) => boolean,
  options: HarnessWatchOptions = {}
): Record<string, AgentTuning> {
  const rows: Record<string, AgentTuning> = {}
  for (const { id, command, cwd, sessionRef } of entries) {
    if (!hasCard(id)) continue
    const tuning = cache.of({ id, command, cwd, sessionRef }, options)
    if (tuning !== null) rows[id] = tuning
  }
  cache.settle()
  return rows
}

/**
 * Dial turns that have not yet been settled by a reply.
 *
 * In memory on purpose. An ask is a claim about a line typed into a live pane,
 * and a pane does not survive the app — so an ask restored from disk after a
 * restart would be a memory of a request nobody can still confirm or refute.
 */
export class TuneAsks {
  private byTerminal = new Map<string, readonly TuneAsk[]>()

  record(terminalId: string, ask: TuneAsk): void {
    const kept = [...(this.byTerminal.get(terminalId) ?? []), ask]
    this.byTerminal.set(terminalId, kept.slice(-ASKS_KEPT))
  }

  of(terminalId: string): TuneAsk[] {
    return [...(this.byTerminal.get(terminalId) ?? [])]
  }

  /** A terminal that ended takes its unsettled asks with it. */
  forget(terminalId: string): void {
    this.byTerminal.delete(terminalId)
  }

  /**
   * One knob's asks, superseded: an RTE pick decides a routed card's model,
   * so an older MDL ask — settled once — would read as refused against the
   * new route's replies (QA 2026-11-03: `group/smart ! opus`).
   */
  forgetKnob(terminalId: string, knob: TuneKnob): void {
    const kept = (this.byTerminal.get(terminalId) ?? []).filter((ask) => ask.knob !== knob)
    if (kept.length > 0) this.byTerminal.set(terminalId, kept)
    else this.byTerminal.delete(terminalId)
  }
}

export interface TuneDeps {
  node: (id: string) => TerminalNodeData | null
  /**
   * Type into the pane. Returns the PTY's own verdict — the input gate that
   * already guards every keystroke (delivery windows, a contaminated input
   * box). Reusing it is deliberate: a second gate invented here would be a
   * second thing to keep in step with the first.
   */
  write: (id: string, data: string) => string | undefined
  asks: TuneAsks
  /** Shared readout cache; an absent one reads the file every time (tests). */
  cache?: TuningCache
  watch?: HarnessWatchOptions
  now?: () => number
  /**
   * The route knob's choices (route program): ['direct', ...groups, ...models]
   * from the gateway catalog, when the card's harness can be routed. Absent =
   * no RTE dial, exactly the rail before the program.
   */
  routeChoices?: (terminalId: string) => readonly string[] | null
  /**
   * Save this launch command on the card and restart the agent in place on
   * it, when that is safe (agent-relaunch.ts). For a harness whose dials are
   * launch flags (HarnessTuning.relaunch); absent, its line is typed instead.
   */
  relaunch?: (terminalId: string, patch: LaunchPatch) => RelaunchVerdict
  /**
   * Where the card's turns go, for a model pick (claude-model-route.ts): a
   * routed card's model is its route. Absent: direct, no catalog.
   */
  routeFor?: (node: TerminalNodeData) => {
    routed: boolean
    catalog: readonly string[]
    /** A gateway model's effort levels (its catalog row). */
    levelsOf?: (id: string) => readonly string[]
  }
  /**
   * The effort levels this card's model takes (owner 2026-11-04): the
   * gateway's catalog row for a routed card. Absent or null: claude's own.
   */
  effortChoices?: (terminalId: string) => readonly string[] | null
}

export type TuneResult = { ok: true; ask: TuneAsk } | { ok: false; reason: string }

/** The whole state of one card's dials, as the renderer's rail consumes it. */
export function tuningStateOf(deps: TuneDeps, terminalId: string): AgentTuningState {
  const node = deps.node(terminalId)
  const harness = node ? harnessFor(node.command) : null
  if (node === null || harness === null) {
    return { harness: null, knobs: [], records: [], tuning: null, asks: [], caveat: null }
  }
  const knobs = [...(harness.tuning?.knobs ?? [])]
  const tuning = (deps.cache ?? new TuningCache()).of(subjectOf(node), deps.watch ?? {})
  // A harness may name its own values, and pi's depend on the model currently
  // loaded — so the reading has to be in hand before the choices are asked for.
  const choices: Partial<Record<TuneKnob, readonly string[]>> = {}
  for (const knob of knobs) {
    const values = harness.tuning?.values?.(knob, tuning)
    if (values) choices[knob] = values
  }
  // The RTE dial reads from CardRouteState, never from the session file; it
  // is listed here only so the rail knows the card has one and what it offers.
  const typed = [...knobs]
  const effortChoices = knobs.includes('effort') ? (deps.effortChoices?.(terminalId) ?? null) : null
  if (effortChoices && effortChoices.length > 0) choices.effort = effortChoices
  const routeChoices = deps.routeChoices?.(terminalId) ?? null
  if (routeChoices) {
    knobs.push('route')
    choices.route = routeChoices
  }
  return {
    harness: harness.id,
    knobs,
    // Absent means "every knob it can set, it also writes down" — true of
    // claude, and the safe default for a harness that has not thought about it.
    records: [...(harness.tuning?.records ?? typed)],
    tuning,
    asks: deps.asks.of(terminalId),
    caveat: harness.tuning?.caveat ?? null,
    ...(Object.keys(choices).length > 0 ? { choices } : {}),
  }
}

/**
 * Turn a dial: type one line into the pane and remember that we did.
 *
 * The ask is recorded only when the PTY accepted the line. An ask nobody typed
 * would show as pending forever, and "pending" is the rail's promise that
 * something is on its way.
 */
export function applyTuning(
  deps: TuneDeps,
  terminalId: string,
  knob: TuneKnob,
  value: string
): TuneResult {
  const node = deps.node(terminalId)
  if (node === null) return { ok: false, reason: 'no such terminal' }
  const harness = harnessFor(node.command)
  if (!harness?.tuning) return { ok: false, reason: 'this agent has no dials' }
  // Both arrive over IPC and both end up inside a line typed into a live pane.
  if (!isTuneKnob(knob)) return { ok: false, reason: 'not a dial' }
  // The route is never typed into the pane: PUT /api/terminal/:id/route sets it.
  if (knob === 'route') return { ok: false, reason: 'the route is set on the card, not typed' }
  if (!harness.tuning.knobs.includes(knob)) return { ok: false, reason: `this agent has no ${knob} dial` }
  // Against the HARNESS's values when it names them, not the shared defaults.
  // For pi this is the difference between setting a model and opening a picker
  // that swallows the pane's input.
  // A command the flag cannot ride (launch-tune.launchOffer) would restart on
  // nothing new: its line is typed instead, as before.
  const relaunching = harness.tuning.relaunch === true && deps.relaunch !== undefined && launchOffer(node.command) !== null
  const offered =
    knob === 'effort' && relaunching
      ? (deps.effortChoices?.(terminalId) ?? null)
      : (harness.tuning.values?.(knob, readTuning(subjectOf(node), deps.watch ?? {})) ?? null)
  // A relaunched model pick is one of the one list's rows (model-pick.ts):
  // launchPick checks it against the gateway's catalog, which this check cannot.
  const allowed = relaunching && knob === 'model' ? true : offered === null || offered.length === 0 ? tuneValueOk(knob, value) : offered.includes(value) && tuneValueOk(knob, value)
  if (!allowed) return { ok: false, reason: `not a ${knob} this agent offers` }
  if (relaunching) return relaunchTuning(deps, node, knob, value)
  const line = harness.tuning.line(knob, value)
  if (line === null) return { ok: false, reason: `this agent has no ${knob} dial` }

  const verdict = deps.write(terminalId, line)
  // Anything but 'allow' means the gate held the line back. Sending the
  // carriage return anyway would submit whatever IS in the box — which on a
  // contaminated box is someone else's half-typed prompt.
  if (verdict !== undefined && verdict !== 'allow') {
    return { ok: false, reason: inputRefusal(verdict) }
  }
  deps.write(terminalId, '\r')

  const ask: TuneAsk = { knob, value, at: (deps.now ?? Date.now)() }
  deps.asks.record(terminalId, ask)
  return { ok: true, ask }
}

/** Why a relaunch did not take the pick now, in the rail's words. */
const RELAUNCH_REFUSAL: Partial<Record<RelaunchVerdict, string>> = {
  busy: 'mid-turn, waiting for an answer, or taking a prompt — pick again once it replies',
  unrestorable: 'saved for its next start — a restart now would lose its conversation',
  blocked: 'not applied — it could not start again, so it was left running as it is',
  gone: 'no such terminal'
}

/**
 * Turn a dial that is a launch flag: the card's command takes the flag (an old
 * one replaced) and main restarts the agent on it. The ask is remembered when
 * the agent restarted or will wake on it; the next reply confirms it.
 */
function relaunchTuning(deps: TuneDeps, node: TerminalNodeData, knob: TuneKnob, value: string): TuneResult {
  // The route knob never comes here (applyTuning refuses it before), so the knob is a launch flag.
  const where = deps.routeFor?.(node) ?? { routed: false, catalog: [] }
  // What it runs at now, carried onto a new model (owner 2026-11-04: keep it).
  const effort = knob === 'model' ? ((deps.cache ?? new TuningCache()).of(subjectOf(node), deps.watch ?? {})?.effort ?? null) : null
  const plan = launchPick({ command: node.command, knob: knob as 'model' | 'effort', value, effort, ...where })
  if ('error' in plan) return { ok: false, reason: plan.error }
  const verdict = deps.relaunch?.(node.id, plan) ?? 'gone'
  const refusal = RELAUNCH_REFUSAL[verdict]
  if (refusal !== undefined) return { ok: false, reason: refusal }
  const ask: TuneAsk = { knob, value, at: (deps.now ?? Date.now)() }
  // Nothing was sent, so there is nothing for a reply to confirm.
  if (verdict !== 'unchanged') deps.asks.record(node.id, ask)
  return { ok: true, ask }
}
