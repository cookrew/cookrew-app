// THE SWEEP THAT KEEPS EVERY CARD'S SUBAGENTS CURRENT (src/main/subagents.ts).
//
// Every few seconds it asks, for each Claude card, which subagents this turn
// has, and tells the renderer and the phone only when a card's list changed.
// It is a poll, not a watch: the subagents directory may not exist until the
// first one starts, and a session can move to a new transcript on resume. With
// the reader's caches a quiet fleet costs a readdir per card that ever had
// subagents and an ENOENT per card that never did.

import type { SubagentInfo } from '../shared/subagents'
import type { MonitorInfo } from '../shared/monitors'
import { liveMonitors, sameMonitors } from '../shared/monitors'
import { sameSubagents } from '../shared/subagents'
import type { SessionHolder } from './claude-live-session'

/**
 * A card that may have subagents. A Claude card (no `harness`, or 'claude')
 * names its session; any other harness names what its reader needs as
 * `sessionId` (a Codex rollout, an Alma thread, an OpenCode session).
 */
export interface SweepCard {
  readonly id: string
  readonly cwd: string
  readonly sessionId: string
  readonly harness?: 'claude' | 'codex' | 'alma' | 'opencode'
}

export interface SubagentSweepDeps {
  readonly cards: () => readonly SweepCard[]
  readonly holders: () => readonly SessionHolder[]
  /** The card's transcript file (claude-fork.ts · locateClaudeSessionFile). */
  readonly locate: (cwd: string, sessionId: string) => string
  readonly read: (transcript: string, processStartedAt: number | null) => Promise<SubagentInfo[]>
  /** Another harness's card (harness-subagents.ts). */
  readonly readOther?: (card: SweepCard) => Promise<SubagentInfo[]>
  /** Let go of what the reader holds for a transcript no card reads any more. */
  readonly forget?: (transcript: string) => void
  /** The session's monitors (subagents.ts · monitors), read beside its subagents. */
  readonly monitors?: (transcript: string, processStartedAt: number | null) => Promise<MonitorInfo[]>
  /** One card's list changed (an empty list when its subagents are gone). */
  readonly announce: (row: { terminalId: string; subagents: SubagentInfo[] }) => void
  /** One card's live monitors changed. */
  readonly announceMonitors?: (row: { terminalId: string; monitors: MonitorInfo[] }) => void
}

export class SubagentSweep {
  private readonly shown = new Map<string, SubagentInfo[]>()
  private readonly watching = new Map<string, MonitorInfo[]>()
  private readonly files = new Map<string, { key: string; file: string }>()
  private running = false

  constructor(private readonly deps: SubagentSweepDeps) {}

  /** Every card's current list, for a renderer or a phone that just connected. */
  snapshot(): Record<string, SubagentInfo[]> {
    return Object.fromEntries(this.shown)
  }

  /** Every card's live monitors, for a renderer or a phone that just connected. */
  monitorsSnapshot(): Record<string, MonitorInfo[]> {
    return Object.fromEntries(this.watching)
  }

  async tick(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      // A process that never said when it started cannot vouch that a
      // subagent began under it: none of its unended subagents reads running.
      const started = new Map<string, number>()
      for (const h of this.deps.holders()) if (h.startedAt !== undefined) started.set(h.sessionId, h.startedAt)
      const seen = new Set<string>()
      for (const card of this.deps.cards()) {
        seen.add(card.id)
        let subs: SubagentInfo[]
        try {
          if (card.harness && card.harness !== 'claude') {
            if (!this.deps.readOther) continue
            subs = await this.deps.readOther(card)
          } else {
            const transcript = this.transcriptOf(card)
            const processStartedAt = started.get(card.sessionId) ?? null
            subs = await this.deps.read(transcript, processStartedAt)
            if (this.deps.monitors) this.setMonitors(card.id, liveMonitors(await this.deps.monitors(transcript, processStartedAt), processStartedAt))
          }
        } catch {
          continue
        }
        this.set(card.id, subs)
      }
      for (const id of [...this.shown.keys()]) if (!seen.has(id)) this.set(id, [])
      for (const id of [...this.watching.keys()]) if (!seen.has(id)) this.setMonitors(id, [])
      for (const [id, hit] of [...this.files]) {
        if (seen.has(id)) continue
        this.files.delete(id)
        this.deps.forget?.(hit.file)
      }
    } finally {
      this.running = false
    }
  }

  /** The transcript the sweep last located for a card, so a stream read need not look again. */
  transcriptFor(id: string): string | null {
    return this.files.get(id)?.file ?? null
  }

  private transcriptOf(card: SweepCard): string {
    const key = `${card.cwd}\n${card.sessionId}`
    const hit = this.files.get(card.id)
    if (hit && hit.key === key) return hit.file
    // The card moved to another session (a resume, a fork): the old one's files are let go.
    if (hit) this.deps.forget?.(hit.file)
    const file = this.deps.locate(card.cwd, card.sessionId)
    this.files.set(card.id, { key, file })
    return file
  }

  private setMonitors(id: string, monitors: MonitorInfo[]): void {
    const before = this.watching.get(id) ?? []
    if (sameMonitors(before, monitors)) return
    if (monitors.length === 0) this.watching.delete(id)
    else this.watching.set(id, monitors)
    this.deps.announceMonitors?.({ terminalId: id, monitors })
  }

  private set(id: string, subs: SubagentInfo[]): void {
    const before = this.shown.get(id) ?? []
    if (sameSubagents(before, subs)) return
    if (subs.length === 0) this.shown.delete(id)
    else this.shown.set(id, subs)
    this.deps.announce({ terminalId: id, subagents: subs })
  }
}
