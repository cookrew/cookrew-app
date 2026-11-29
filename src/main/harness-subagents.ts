// EVERY HARNESS'S SUBAGENTS, BEHIND ONE FACE (owner 2026-11-29: "add subagent
// support for other harnesses"). Claude's are read by subagents.ts; Codex,
// Alma and OpenCode keep theirs in their own stores (subagents-codex.ts,
// subagents-alma.ts, subagents-opencode.ts). This module answers, for those
// three: a card's children, where a child's transcript is, and, for the two
// whose transcript is not a file a parser reads (an Alma task, an OpenCode
// session in a database), the transcript itself as one exchange.
//
// None of the three says where the owner's last prompt was the way a Claude
// transcript does, so a card shows its running children and those that ended
// within RECENT_MS, rather than "this turn's".

import type { SubagentInfo } from '../shared/subagents'
import type { TraceDocument, TraceKind } from './trace'
import { AlmaTaskReader } from './subagents-alma'
import { CodexChildReader } from './subagents-codex'
import { OpencodeChildReader } from './subagents-opencode'

export type ChildHarness = 'codex' | 'alma' | 'opencode'

/** How long an ended child stays on its card when the harness cannot say where the turn began. */
export const RECENT_MS = 15 * 60_000

export function recentSubagents(all: readonly SubagentInfo[], now: number, window: number = RECENT_MS): SubagentInfo[] {
  return all.filter((s) => s.state === 'running' || now - s.lastAt < window)
}

/** A child transcript with no file of its own is addressed by one of these, never read from disk. */
const SYNTHETIC = /^(alma-task|opencode-child):([A-Za-z0-9_-]+)$/

export interface ChildStream {
  readonly file: string
  readonly kind: TraceKind
  /** A built transcript: present though no such file exists. */
  readonly synthetic?: boolean
}

export class HarnessSubagents {
  constructor(
    private readonly codex = new CodexChildReader(),
    private readonly alma = new AlmaTaskReader(),
    private readonly opencode = new OpencodeChildReader()
  ) {}

  /** A card's children: `ref` is its rollout (codex), thread (alma) or session (opencode). */
  async read(harness: ChildHarness, ref: string, now: number = Date.now()): Promise<SubagentInfo[]> {
    const all = harness === 'codex' ? await this.codex.read(ref, now) : harness === 'alma' ? await this.alma.read(ref, now) : await this.opencode.read(ref, now)
    return recentSubagents(all, now)
  }

  /** Where one child's transcript is read from. */
  streamOf(harness: ChildHarness, childId: string): ChildStream | null {
    if (!/^[A-Za-z0-9_-]+$/.test(childId)) return null
    if (harness === 'codex') {
      const file = this.codex.fileOf(childId)
      return file ? { file, kind: 'codex' } : null
    }
    return harness === 'alma' ? { file: `alma-task:${childId}`, kind: 'alma', synthetic: true } : { file: `opencode-child:${childId}`, kind: 'opencode', synthetic: true }
  }

  /** A built transcript for a synthetic address; null for a real file, which its parser reads. */
  async documentOf(file: string, now: number = Date.now()): Promise<TraceDocument | null> {
    const m = SYNTHETIC.exec(file)
    if (!m) return null
    const block = m[1] === 'alma-task' ? await this.alma.block(m[2], now) : await this.opencode.block(m[2], now)
    return { blocks: block ? [block] : [], markers: [], bytesRead: 0 }
  }

  /** The real file whose changes move a synthetic transcript, for the change watcher. */
  watchFileOf(file: string): string {
    const m = SYNTHETIC.exec(file)
    if (!m) return file
    return m[1] === 'alma-task' ? this.alma.tasksFile : this.opencode.databaseFile
  }
}
