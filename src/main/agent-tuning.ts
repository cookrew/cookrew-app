// Reading and turning an agent's two dials (shared/agent-tuning) — the main
// half: the session file is the readout; the control is a line typed into the
// PTY, or for a harness whose dials are launch flags (claude) a restart in
// place on the new command (agent-relaunch.ts).
//
// Nothing here knows about Electron. The PTY table and the node store arrive
// as two functions, so the whole path — refuse mid-turn, type one line,
// remember the ask, read it back off the record — is exercisable in a test
// with a temp directory and a fake pane.

import { closeSync, openSync, readSync, statSync } from 'node:fs'
import {
  TUNE_KNOBS,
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

export type { RelaunchVerdict } from './agent-relaunch'

/**
 * How far back a COLD read looks, in escalating steps.
 *
 * The default suits a harness that stamps every reply: the dials are on the
 * last record, 32 KB reaches past a few ordinary turns, and 256 KB is the
 * retry for a turn with a long tool transcript.
 *
 * It does NOT suit a harness that stamps once per TURN. Codex writes its
 * `turn_context` when a turn STARTS, so the distance from EOF is the whole
 * turn's output — measured on this fleet, three live codex agents had their
 * last one 452 KB, 941 KB and 3.0 MB back in rollouts of 10-64 MB, and all
 * three showed no tag at all. So a harness may declare its own steps
 * (HarnessTuning.tailSteps) and codex declares much larger ones.
 *
 * The escalation is only ever paid ONCE per file: after a cold read the cache
 * below follows the file forward by its appended bytes alone.
 */
const TAIL_STEPS = [32 * 1024, 256 * 1024] as const

/**
 * How far back a WARM read looks past the last byte it already scanned.
 *
 * A record can straddle the boundary between what was read and what was
 * appended since, so the window starts slightly before the old end. One record
 * is far smaller than this; the overlap is cheap insurance against splitting
 * the very record we are looking for.
 */
const APPEND_OVERLAP = 64 * 1024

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

function scanTail(file: string, tuning: HarnessTuning): AgentTuning | null {
  const records = tuning.records ?? TUNE_KNOBS
  let best: AgentTuning | null = null
  for (const step of tuning.tailSteps ?? TAIL_STEPS) {
    const { lines, from } = tailLines(file, step)
    // Each larger window is a superset of the last, so the newer result wins
    // outright; merging only guards the fields it did not restate.
    best = mergedOver(best, newestIn(lines, tuning))
    // ESCALATE UNTIL EVERY RECORDED DIAL IS FILLED, not until something is.
    //
    // Returning the first non-null answer meant a window that happened to
    // contain a reply — which every window does — stopped the search with the
    // model found and the effort still missing. Pi is where that showed:
    // its level record sits at the START of the session, so the effort read
    // as unknown on every pi card while the first 64 KB cheerfully answered.
    if (complete(best, records)) return best
    // The window already reached byte 0 — a larger step would read the same
    // bytes again and find the same nothing.
    if (from === 0) break
  }
  return best
}

/** Every dial this harness records has a value. */
function complete(tuning: AgentTuning | null, records: readonly TuneKnob[]): boolean {
  if (tuning === null) return false
  return records.every((knob) => (knob === 'model' ? tuning.model : tuning.effort) !== null)
}

/**
 * The newest reading in these lines, scanning backwards and MERGING.
 *
 * Merging, because a record may carry only one dial: claude's acknowledgment
 * of `/model` names a model and says nothing about effort, and taking it whole
 * would blank an effort that is still perfectly well known. Each field is
 * filled from the newest record that states it.
 *
 * The walk stops as soon as every dial the harness RECORDS is filled — which
 * is what keeps it from reading a whole session file for a field that harness
 * never writes (pi records no effort at all).
 */
function newestIn(lines: readonly string[], tuning: HarnessTuning): AgentTuning | null {
  const records = tuning.records ?? TUNE_KNOBS
  let model: string | null = null
  let effort: string | null = null
  let at: number | null = null
  // Newest first: the dials are whatever the most recent record says, and a
  // forward scan would hand back the settings the session STARTED on.
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    if (line.length === 0) continue
    let record: unknown
    try {
      record = JSON.parse(line)
    } catch {
      // A torn final line (the harness is mid-append) or the partial first
      // line of the window. Neither is an error; the next line back is fine.
      continue
    }
    const found = tuning.read(record)
    if (found === null) continue
    if (model === null && found.model !== null) {
      model = found.model
      at ??= found.at
    }
    if (effort === null && found.effort !== null) {
      effort = found.effort
      at ??= found.at
    }
    const wantModel = records.includes('model') ? model !== null : true
    const wantEffort = records.includes('effort') ? effort !== null : true
    if (wantModel && wantEffort) break
  }
  return model === null && effort === null ? null : { model, effort, at }
}

/** The newest record carrying dials in [from, EOF), or null if there is none. */
function scanWindow(file: string, tuning: HarnessTuning, from: number): AgentTuning | null {
  let fd: number | null = null
  try {
    const size = statSync(file).size
    if (size <= from) return null
    const buffer = Buffer.allocUnsafe(size - from)
    fd = openSync(file, 'r')
    const read = readSync(fd, buffer, 0, size - from, from)
    const lines = buffer.subarray(0, read).toString('utf8').split('\n')
    return newestIn(from > 0 ? lines.slice(1) : lines, tuning)
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** The last `window` bytes of a file as lines, minus the partial one in front. */
function tailLines(file: string, window: number): { lines: string[]; from: number } {
  let fd: number | null = null
  try {
    const size = statSync(file).size
    const from = Math.max(0, size - window)
    const length = size - from
    if (length <= 0) return { lines: [], from: 0 }
    const buffer = Buffer.allocUnsafe(length)
    fd = openSync(file, 'r')
    const read = readSync(fd, buffer, 0, length, from)
    const lines = buffer.subarray(0, read).toString('utf8').split('\n')
    // A window that did not start at byte 0 begins mid-record. Dropping it
    // costs one record of readout and saves a parse of half of one.
    return { lines: from > 0 ? lines.slice(1) : lines, from }
  } catch {
    return { lines: [], from: 0 }
  } finally {
    if (fd !== null) closeSync(fd)
  }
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
  tuning: AgentTuning | null
}

export class TuningCache {
  private held = new Map<string, CachedRead>()

  of(subject: TuningSubject, options: HarnessWatchOptions = {}): AgentTuning | null {
    const harness = harnessFor(subject.command)
    const file = tuningFile(subject, options)
    if (file === null || !harness?.tuning) return null
    let stamp: { size: number; mtimeMs: number }
    try {
      const stat = statSync(file)
      stamp = { size: stat.size, mtimeMs: stat.mtimeMs }
    } catch {
      return null
    }
    const prior = this.held.get(subject.id)
    if (
      prior !== undefined &&
      prior.file === file &&
      prior.size === stamp.size &&
      prior.mtimeMs === stamp.mtimeMs
    ) {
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
    return tuning
  }

  forget(terminalId: string): void {
    this.held.delete(terminalId)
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
  hasCard: (terminalId: string) => boolean
): Record<string, AgentTuning> {
  const rows: Record<string, AgentTuning> = {}
  for (const { id, command, cwd, sessionRef } of entries) {
    if (!hasCard(id)) continue
    const tuning = cache.of({ id, command, cwd, sessionRef })
    if (tuning !== null) rows[id] = tuning
  }
  return rows
}

/**
 * Fresh fields over what was already known.
 *
 * The appended bytes may state only one dial — a `/model` acknowledgment says
 * nothing about effort — so replacing wholesale would blank the other one on
 * every model change. Nothing fresh at all leaves the prior reading standing:
 * no new statement is not the same as a new statement of nothing.
 */
function mergedOver(prior: AgentTuning | null, fresh: AgentTuning | null): AgentTuning | null {
  if (fresh === null) return prior
  if (prior === null) return fresh
  return {
    model: fresh.model ?? prior.model,
    effort: fresh.effort ?? prior.effort,
    at: fresh.at ?? prior.at
  }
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
