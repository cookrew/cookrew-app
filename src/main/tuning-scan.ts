// HOW AN AGENT'S DIALS ARE READ OFF ITS SESSION FILE: the windows a cold read
// looks back through, the newest record that states each dial, and the bytes
// appended since a warm one. Pure but for the reads, and apart from the rest of
// agent-tuning.ts on purpose: the readings are kept between starts
// (kept-dials.ts) for as long as a file stands as it was, so a reading must
// not outlive the code that made it. The build puts a digest of this module
// and of each harness's reader into the daemon
// (scripts/turn-parsers-digest.mjs · DIAL_READERS); a change here, or in what
// this imports, is another digest, and every file is read again, once.

import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { TUNE_KNOBS, type AgentTuning, type HarnessTuning, type TuneKnob } from '../shared/agent-tuning'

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
 * (agent-tuning.ts · TuningCache) follows the file forward by its appended bytes alone.
 */
export const TAIL_STEPS = [32 * 1024, 256 * 1024] as const

/**
 * How far back a WARM read looks past the last byte it already scanned.
 *
 * A record can straddle the boundary between what was read and what was
 * appended since, so the window starts slightly before the old end. One record
 * is far smaller than this; the overlap is cheap insurance against splitting
 * the very record we are looking for.
 */
export const APPEND_OVERLAP = 64 * 1024

export function scanTail(file: string, tuning: HarnessTuning): AgentTuning | null {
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
export function scanWindow(file: string, tuning: HarnessTuning, from: number): AgentTuning | null {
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
 * Fresh fields over what was already known.
 *
 * The appended bytes may state only one dial — a `/model` acknowledgment says
 * nothing about effort — so replacing wholesale would blank the other one on
 * every model change. Nothing fresh at all leaves the prior reading standing:
 * no new statement is not the same as a new statement of nothing.
 */
export function mergedOver(prior: AgentTuning | null, fresh: AgentTuning | null): AgentTuning | null {
  if (fresh === null) return prior
  if (prior === null) return fresh
  return {
    model: fresh.model ?? prior.model,
    effort: fresh.effort ?? prior.effort,
    at: fresh.at ?? prior.at
  }
}
