// THE ONE READER OF CLAUDE'S SUBAGENT FILES (what they mean: subagents.ts).
//
// It keeps every file's parsed facts on its size and mtime, so a sweep over an
// unchanged fleet costs a readdir per card and a stat per subagent. Three
// things keep an old session and a restart cheap (measured 2026-12-25 on the
// 216 cards of one machine):
//
//   A SUBAGENT TOO OLD TO BE SHOWN IS NOT READ. A card shows this turn's
//   subagents and the ones still running. One whose file was last written
//   before this turn's prompt and before the live process started can be
//   neither, whatever the file says: 324 of 347 files, 84 MB of tails a cold
//   sweep read and parsed to throw away.
//
//   THE MAIN TRANSCRIPT'S SIGNALS OUTLIVE THE DAEMON
//   (subagent-signals-store.ts). A restart reads what was appended since
//   instead of scanning every transcript again from its end.
//
//   A COLD SCAN IS ONE PASS IN SHORT HOLDS (subagent-main-scan.ts).

import { open, readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { SubagentInfo } from '../shared/subagents'
import type { MonitorInfo } from '../shared/monitors'
import { holdsMark, MAIN_MAX_BYTES, markAfter, readAppended, scanMain, turnOfTheLoop, type Pause } from './subagent-main-scan'
import type { KeptMain, SignalsStore } from './subagent-signals-store'
import {
  asRec,
  factsOf,
  infoOf,
  journalOf,
  NO_SIGNALS,
  scriptMetaOf,
  stamp,
  subagentsDirOf,
  tail,
  turnSubagents,
  workflowRunOf,
  type MainSignals,
  type Notified,
  type SubagentFacts
} from './subagents'

/** A subagent's head (its first record, for startedAt) is read once; its tail on every change. */
const HEAD_BYTES = 64 * 1024
const TAIL_BYTES = 256 * 1024
/**
 * How far the newest time written in a file may lead the file's own last
 * write: none, on one clock. The margin is for a clock set back between the
 * two, and costs only a read that was not needed.
 */
const AGE_MARGIN_MS = 5 * 60_000
/** The newest results a kept `returned` holds beside the ones a subagent can still ask for. */
const RECENT_RETURNS = 256

/** What a card can show: this turn's subagents, and the ones running under the live process. */
export interface ShowWindow {
  /** When the owner's last prompt was sent; null when none is known. */
  readonly turnStart: number | null
  /** When the live process started; null when none is alive. */
  readonly processStartedAt: number | null
}

/**
 * True when nothing first written by `lastWrittenAt` can be shown: it started
 * before this turn (or there is none), and before the live process (or there
 * is none), so it is neither this turn's nor running.
 */
export function tooOldToShow(lastWrittenAt: number, window: ShowWindow): boolean {
  const latest = lastWrittenAt + AGE_MARGIN_MS
  return (window.turnStart === null || latest < window.turnStart) && (window.processStartedAt === null || latest < window.processStartedAt)
}

/**
 * The `returned` worth keeping across a restart: the results a subagent the
 * reader knows can still ask for (`asked`, the calls that started them), and
 * the newest ones, whose subagent the reader may not have met yet. The rest
 * are the results of ordinary tool calls, thousands in a long session, that
 * nothing asks about.
 */
export function keptReturned(returned: ReadonlyMap<string, Notified>, asked: ReadonlySet<string> | undefined): Map<string, Notified> {
  const firstRecent = returned.size - RECENT_RETURNS
  const out = new Map<string, Notified>()
  let index = 0
  for (const [id, how] of returned) {
    if (index >= firstRecent || asked?.has(id)) out.set(id, how)
    index += 1
  }
  return out
}

export interface SubagentReaderOptions {
  /** Where the main transcripts' signals are kept across a restart; without one nothing is. */
  readonly store?: SignalsStore
  /** How a long read lets go of the thread. */
  readonly pause?: Pause
}

export class SubagentReader {
  /** Each subagent's parsed facts, by transcript file, kept while its files' size and mtime hold. */
  private readonly subs = new Map<string, { key: string; facts: SubagentFacts }>()
  private readonly mains = new Map<string, KeptMain>()
  /** Main transcripts being read now, so two askers share one read. */
  private readonly reading = new Map<string, Promise<MainSignals>>()
  /** Transcripts whose subagents this run has looked at: only their `returned` may be cut when kept. */
  private readonly surveyed = new Set<string>()
  private readonly pause: Pause

  constructor(private readonly options: SubagentReaderOptions = {}) {
    this.pause = options.pause ?? turnOfTheLoop
  }

  /** This turn's subagents of the session whose transcript is `transcript`; [] when it never had any. */
  async read(transcript: string, processStartedAt: number | null): Promise<SubagentInfo[]> {
    const dir = subagentsDirOf(transcript)
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      this.surveyed.add(transcript)
      return []
    }
    const ids = names.flatMap((n) => /^agent-([A-Za-z0-9_-]+)\.meta\.json$/.exec(n)?.slice(1, 2) ?? [])
    const hasRuns = names.includes('workflows')
    if (ids.length === 0 && !hasRuns) {
      this.surveyed.add(transcript)
      return []
    }
    const main = await this.mainSignals(transcript, processStartedAt)
    const window: ShowWindow = { turnStart: main.turnStart, processStartedAt }
    const runs = hasRuns ? await this.runsIn(transcript, path.join(dir, 'workflows'), window) : []
    const all: SubagentInfo[] = []
    for (const id of ids) {
      const resumedAt = main.resumed.get(id)
      // One sent back to work runs again from there, however old its file: it is always read.
      const facts = await this.factsFor(dir, id, resumedAt === undefined ? window : null)
      if (!facts) continue
      // The call that started a foreground one came back when its FIRST run ended: no word on a run resumed since.
      const returned = facts.background || facts.toolUseId === null || resumedAt !== undefined ? undefined : main.returned.get(facts.toolUseId)
      const notified = main.notified.get(id) ?? returned
      all.push(infoOf(id, facts, { processStartedAt, notified, ...(resumedAt !== undefined ? { resumedAt } : {}) }))
    }
    this.surveyed.add(transcript)
    all.push(...runs)
    return turnSubagents(all, main.turnStart)
  }

  /** Each workflow run under <session>/subagents/workflows/ that can be shown, as one child each. */
  private async runsIn(transcript: string, runsDir: string, window: ShowWindow): Promise<SubagentInfo[]> {
    let runIds: string[]
    try {
      runIds = (await readdir(runsDir)).filter((n) => /^[A-Za-z0-9_-]+$/.test(n))
    } catch {
      return []
    }
    const session = transcript.replace(/\.jsonl$/, '')
    const out: SubagentInfo[] = []
    for (const runId of runIds) {
      const runDir = path.join(runsDir, runId)
      const journalFile = path.join(runDir, 'journal.jsonl')
      const born = await stat(journalFile).catch(() => null)
      if (!born) continue
      // A run starts with its journal's first line: no later than the journal was last written.
      if (tooOldToShow(born.mtimeMs, window)) continue
      const journal = journalOf(await this.cachedLines(journalFile))
      const facts = new Map<string, SubagentFacts>()
      for (const a of journal.started) {
        const f = await this.factsFor(runDir, a.agentId)
        if (f) facts.set(a.agentId, f)
      }
      out.push(
        workflowRunOf(
          { runId, journal, facts, ended: await this.runEnd(path.join(session, 'workflows', `${runId}.json`)), script: await this.scriptOf(path.join(session, 'workflows', 'scripts'), runId), bornAt: born.birthtimeMs || born.mtimeMs },
          { processStartedAt: window.processStartedAt }
        )
      )
    }
    return out
  }

  private readonly lines = new Map<string, { key: string; lines: string[] }>()
  private readonly ends = new Map<string, { status: string; name?: string; summary?: string } | null>()
  private readonly scripts = new Map<string, { name: string | null; description: string | null; phases: string[] }>()

  /** A small file's lines, re-read only when it changed (a run's journal: a line per agent start and end). */
  private async cachedLines(file: string): Promise<string[]> {
    const key = await stamp(file)
    const hit = this.lines.get(file)
    if (hit && key !== null && hit.key === key) return hit.lines
    const lines = await tail(file, TAIL_BYTES)
    if (key !== null) this.lines.set(file, { key, lines })
    return lines
  }

  /** The run's end record: absent while it runs, kept once read (an ended run does not change). */
  private async runEnd(file: string): Promise<{ status: string; name?: string; summary?: string } | null> {
    const held = this.ends.get(file)
    if (held) return held
    try {
      const rec = asRec(JSON.parse(await readFile(file, 'utf8')))
      if (!rec) return null
      const end = {
        status: typeof rec.status === 'string' ? rec.status : 'completed',
        ...(typeof rec.workflowName === 'string' ? { name: rec.workflowName } : {}),
        ...(typeof rec.summary === 'string' ? { summary: rec.summary } : {})
      }
      this.ends.set(file, end)
      return end
    } catch {
      return null
    }
  }

  /** The run's script meta (name, phases), read once: <name>-<runId>.js. */
  private async scriptOf(scriptsDir: string, runId: string): Promise<{ name: string | null; description: string | null; phases: string[] }> {
    const key = path.join(scriptsDir, runId)
    const held = this.scripts.get(key)
    if (held) return held
    try {
      const file = (await readdir(scriptsDir)).find((n) => n.endsWith(`-${runId}.js`))
      if (!file) return { name: null, description: null, phases: [] }
      const meta = scriptMetaOf(await readFile(path.join(scriptsDir, file), 'utf8'))
      const named = { ...meta, name: meta.name ?? file.slice(0, -(runId.length + 4)) }
      this.scripts.set(key, named)
      return named
    } catch {
      return { name: null, description: null, phases: [] }
    }
  }

  /** Every background task found in this session, oldest first. The caller picks the live ones. */
  async monitors(transcript: string, processStartedAt: number | null): Promise<MonitorInfo[]> {
    const main = await this.mainSignals(transcript, processStartedAt)
    return [...main.monitors.values()].sort((a, b) => a.startedAt - b.startedAt)
  }

  /** Forget a session's files, when its card goes or moves to another session. */
  forget(transcript: string): void {
    const dir = subagentsDirOf(transcript) + path.sep
    const held = this.mains.delete(transcript)
    this.surveyed.delete(transcript)
    for (const key of [...this.subs.keys()]) if (key.startsWith(dir)) this.subs.delete(key)
    for (const key of [...this.lines.keys()]) if (key.startsWith(dir)) this.lines.delete(key)
    const session = transcript.replace(/\.jsonl$/, '') + path.sep
    for (const key of [...this.ends.keys()]) if (key.startsWith(session)) this.ends.delete(key)
    for (const key of [...this.scripts.keys()]) if (key.startsWith(session)) this.scripts.delete(key)
    if (held) this.options.store?.changed(() => this.kept())
  }

  /** What the main transcript says; one read however many ask at once. */
  private mainSignals(transcript: string, processStartedAt: number | null): Promise<MainSignals> {
    const key = `${processStartedAt}\n${transcript}`
    const going = this.reading.get(key)
    if (going) return going
    const read = this.readMain(transcript, processStartedAt).finally(() => this.reading.delete(key))
    this.reading.set(key, read)
    return read
  }

  /**
   * Read back to the last prompt and the live process's start on a cold open,
   * within MAIN_MAX_BYTES. Then read only what is appended: by this run, or
   * by the one before it when the store kept where that one stopped.
   */
  private async readMain(transcript: string, processStartedAt: number | null): Promise<MainSignals> {
    let st: { size: number; ino: number }
    try {
      st = await stat(transcript)
    } catch {
      return NO_SIGNALS
    }
    const held = this.mains.get(transcript) ?? (await this.keptFor(transcript, st, processStartedAt))
    // More appended than a cold open would read is read as one: a bounded scan from the end.
    if (held && held.ino === st.ino && held.processStartedAt === processStartedAt && st.size >= held.offset && st.size - held.offset <= MAIN_MAX_BYTES) {
      const read = st.size === held.offset ? null : await readAppended(transcript, held.offset, st.size, held.signals, this.pause)
      // Nothing new, or only the start of a line still being written: what is held stands.
      if (read === null || read.end === held.offset) {
        if (!this.mains.has(transcript)) this.mains.set(transcript, held)
        return held.signals
      }
      this.hold(transcript, { ...held, offset: read.end, mark: markAfter(held.mark, read.mark), signals: read.signals })
      return read.signals
    }
    const scan = await scanMain(transcript, st.size, processStartedAt, this.pause)
    // Unreadable this time: nothing is held, and the next ask scans again.
    if (scan === null) return NO_SIGNALS
    this.hold(transcript, { ino: st.ino, offset: scan.end, processStartedAt, mark: scan.mark, signals: scan.signals })
    return scan.signals
  }

  /**
   * What the run before kept for this transcript, when it was read from this
   * file, under this process, and the file still holds what it held there.
   */
  private async keptFor(transcript: string, st: { size: number; ino: number }, processStartedAt: number | null): Promise<KeptMain | null> {
    const kept = await this.options.store?.take(transcript)
    if (!kept || kept.ino !== st.ino || kept.processStartedAt !== processStartedAt || kept.offset > st.size) return null
    return (await holdsMark(transcript, kept.offset, kept.mark)) ? kept : null
  }

  private hold(transcript: string, main: KeptMain): void {
    this.mains.set(transcript, main)
    this.options.store?.changed(() => this.kept())
  }

  /** What is worth keeping across a restart: every transcript's signals, `returned` cut to what can still be asked of it. */
  private kept(): Map<string, KeptMain> {
    const asked = new Map<string, Set<string>>()
    for (const [file, hit] of this.subs) {
      if (hit.facts.toolUseId === null) continue
      const dir = path.dirname(file)
      asked.set(dir, (asked.get(dir) ?? new Set<string>()).add(hit.facts.toolUseId))
    }
    const out = new Map<string, KeptMain>()
    for (const [transcript, main] of this.mains) {
      // Before its subagents were looked at, nothing says which results they still ask for: all are kept.
      const returned = this.surveyed.has(transcript) ? keptReturned(main.signals.returned, asked.get(subagentsDirOf(transcript))) : main.signals.returned
      out.set(transcript, { ...main, signals: { ...main.signals, returned } })
    }
    return out
  }

  /**
   * A subagent's facts: re-read only when its meta or its transcript changed;
   * its start is read once. Null too for one that `window` cannot show, which
   * is then not read at all.
   */
  private async factsFor(dir: string, id: string, window: ShowWindow | null = null): Promise<SubagentFacts | null> {
    const metaFile = path.join(dir, `agent-${id}.meta.json`)
    const file = path.join(dir, `agent-${id}.jsonl`)
    const written = await stat(file).catch(() => null)
    if (written === null) return null
    if (window !== null && tooOldToShow(written.mtimeMs, window)) return null
    const metaKey = await stamp(metaFile)
    if (metaKey === null) return null
    const size = written.size
    const key = `${metaKey}|${size}:${written.mtimeMs}`
    const hit = this.subs.get(file)
    if (hit && hit.key === key) return hit.facts
    try {
      const meta = await readFile(metaFile, 'utf8')
      const lines = await tail(file, TAIL_BYTES)
      // Its first record, for when it started: in the tail while the file is small, else read once.
      const head = size <= TAIL_BYTES ? [] : hit ? [] : (await headLines(file)).slice(0, 5)
      const facts = factsOf(meta, [...head, ...lines])
      if (!facts) return null
      const kept = hit && size > TAIL_BYTES ? { ...facts, startedAt: hit.facts.startedAt } : facts
      this.subs.set(file, { key, facts: kept })
      return kept
    } catch {
      return null
    }
  }
}

async function headLines(file: string): Promise<string[]> {
  try {
    const handle = await open(file, 'r')
    try {
      const buffer = Buffer.alloc(HEAD_BYTES)
      const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0)
      const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n')
      return lines.slice(0, -1)
    } finally {
      await handle.close()
    }
  } catch {
    return []
  }
}
