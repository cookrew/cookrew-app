// GIVING A ROLE TO A RUNNING AGENT (Roles + TODO design, 2026-12-05/06): the
// role goes into that session as one message, so it lasts for this session
// only (the card shows a DASHED badge). The UI has already held its 4 s undo
// before it asks for this.
//
//   - Busy agent: the message waits; it goes in when the turn ends.
//   - After a /compact the message goes in again: compaction can drop it.
//   - ONE session role per card. A second one REPLACES the first: the old
//     session copy is removed, and the agent is told by name which role the
//     new one replaces.
//   - The role belongs to the SESSION, not the process. A --resume or a
//     reattach of the same session keeps it (and its copy); a new session id
//     ends it, whether from a fresh spawn or a /clear, and the copy goes.
//
// An agent that reads files is pointed at ROLE.md in its session copy
// (role-session.ts) and never sent the role's text, so the text is not copied
// into dispatch records or the turn ledger. A harness without file-based
// delivery is refused. Nothing global is ever installed.

import type { SessionRole, SavedRole, RoleSkill } from '../shared/role'
import { rolePointerMessage } from '../shared/role'
import type { TerminalActivity, TurnPhase } from '../shared/turn'
import type { GivenRoleState, InstalledRole } from './role-session'

export interface RoleGiveDeps {
  /** The card's folder, or null when it is not an agent card here. */
  cardOf(terminalId: string): { cwd: string; agent: boolean } | null
  /** Its phase right now (turn tracker). */
  phaseOf(terminalId: string): TurnPhase | null
  /** The session the card is bound to now (its harness's session id/ref), or null before it is known. */
  sessionKeyOf(terminalId: string): string | null
  /** The role's skills with their bodies (roles.ts · skillsOf). */
  skillsOf(role: SavedRole): RoleSkill[]
  /** Copy it into the card's `given` slot (role-session.ts), replacing what was there. */
  install(role: SavedRole, skills: readonly RoleSkill[], card: { terminalId: string; cwd: string }): InstalledRole
  /** Remove the card's `given` slot. */
  uninstall(terminalId: string): void
  /** True when the harness can read a file the message names. */
  readsFiles(terminalId: string): boolean
  persist?(terminalId: string, state: GivenRoleState): void
  /** Submit the text as the agent's next prompt: its dispatch id ('' when none), null when refused (busy). */
  send(terminalId: string, text: string): Promise<string | null>
  /** An accepted dispatch that did not go in after all (failed, interrupted). */
  deliveryFailed(dispatchId: string): boolean
  /** Show it on the card: the dashed badge, or nothing. */
  publish(terminalId: string, role: SessionRole | null): void
  now(): number
}

interface Held extends GivenRoleState {
  roleFile: string
  compacting: boolean
  /** Restored state cannot send until the pane is reattached or resumed. */
  awaitingAttach: boolean
}

/** A Codex session key is its rollout's path; a resume names the session by the UUID inside it. */
const SESSION_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/** The launch line resumes this session: by the key itself, or the UUID the key carries. */
export function resumesSession(launchLine: string, sessionKey: string): boolean {
  if (launchLine.includes(sessionKey)) return true
  const uuid = SESSION_UUID.exec(sessionKey)?.[0]
  return uuid !== undefined && launchLine.toLowerCase().includes(uuid.toLowerCase())
}

/** Idle and replied take a prompt; thinking and waiting do not. */
const takesPrompt = (phase: TurnPhase | null): boolean => phase === null || phase === 'idle' || phase === 'replied'

const isCompact = (prompt: string | null | undefined): boolean => /^\s*\/compact\b/.test(prompt ?? '')

export const ROLE_DELIVERY_UNSUPPORTED = 'This harness cannot load a role from a session file. Choose an agent that supports file-based roles.'

export class RoleGiver {
  private readonly held = new Map<string, Held>()
  private readonly sending = new Set<string>()

  constructor(private readonly deps: RoleGiveDeps) {}

  /** The role the card holds or waits for. */
  roleOf(terminalId: string): SessionRole | null {
    return this.held.get(terminalId)?.role ?? null
  }

  /**
   * Give the role. Sent now when the agent is free, queued otherwise.
   * Throws when the card is not an agent here.
   */
  async give(role: SavedRole, terminalId: string): Promise<SessionRole> {
    const card = this.deps.cardOf(terminalId)
    if (!card) throw new Error('That card is not an agent on this machine.')
    if (!card.agent) throw new Error('A plain shell cannot take a role: start an agent in it first.')
    if (!this.deps.readsFiles(terminalId)) throw new Error(ROLE_DELIVERY_UNSUPPORTED)
    // The agent is told what it replaces only if it was ever told the old one.
    const before = this.held.get(terminalId)
    const replaces = before && before.owed !== 'first' ? before.role.name : before?.replaces
    const installed = this.deps.install(role, this.deps.skillsOf(role), { terminalId, cwd: card.cwd })
    // kind is a field of the pre-2026-12-07 assignment file only; a role no longer carries one.
    const session: SessionRole = { roleId: role.id, name: role.name, kind: role.kind ?? 'executor', pending: true, givenAt: this.deps.now() }
    const held: Held = {
      role: session,
      roleFile: installed.roleFile,
      compacting: false,
      awaitingAttach: false,
      sessionKey: this.deps.sessionKeyOf(terminalId),
      owed: 'first',
      sent: null,
      ...(replaces ? { replaces } : {})
    }
    this.persist(terminalId, held)
    this.held.set(terminalId, held)
    this.deps.publish(terminalId, session)
    await this.flush(terminalId)
    return this.roleOf(terminalId) ?? session
  }

  /**
   * A role the last run gave, read back at start-up. It waits for the pane to
   * reattach (or resume) its session before anything is sent. The last run's
   * dispatch is forgotten: a restart marks every open dispatch interrupted,
   * including one whose pointer had already gone in, and that is no reason to
   * send it again.
   */
  restore(terminalId: string, state: GivenRoleState & { roleFile: string }): void {
    this.held.set(terminalId, { ...state, sent: null, compacting: false, awaitingAttach: true })
  }

  private persist(terminalId: string, h: Held): void {
    const { role, sessionKey, owed, sent, replaces } = h
    try {
      this.deps.persist?.(terminalId, { role, sessionKey, owed, sent, ...(replaces ? { replaces } : {}) })
    } catch (error) {
      console.error('[roles] could not record the session assignment:', error)
    }
  }

  /** Taken back (the card's ⋯, or the CLI): nothing more goes in; the copy is removed. */
  clear(terminalId: string): boolean {
    const had = this.held.delete(terminalId)
    this.deps.uninstall(terminalId)
    if (had) this.deps.publish(terminalId, null)
    return had
  }

  /** The card is gone, or its session ended: the role ends with it. */
  sessionEnded(terminalId: string): void {
    this.clear(terminalId)
  }

  /**
   * A pane was started for the card. A new process that RESUMES the session
   * the role was given to keeps it (its launch line names that session); any
   * other new process is a new session and ends it. A reattach is no new
   * process at all.
   */
  spawned(terminalId: string, newProcess: boolean, launchLine: string): void {
    const h = this.held.get(terminalId)
    if (!h) return
    if (newProcess && !(h.sessionKey && resumesSession(launchLine, h.sessionKey))) {
      this.sessionEnded(terminalId)
      return
    }
    if (h.awaitingAttach && !this.sessionChanged(terminalId, h)) {
      h.awaitingAttach = false
      this.deps.publish(terminalId, h.role)
    }
  }

  /** A compaction the tracker proved (a Claude transcript rotation): same conversation, new session id. */
  compacted(terminalId: string): void {
    const h = this.held.get(terminalId)
    if (!h) return
    h.sessionKey = this.deps.sessionKeyOf(terminalId)
    if (h.owed !== 'first') h.owed = 'again'
    this.persist(terminalId, h)
    void this.flush(terminalId)
  }

  /** Every activity from the turn tracker: a turn's end lets a queued role in. */
  onActivity(a: TerminalActivity): void {
    const h = this.held.get(a.terminalId)
    if (!h || h.awaitingAttach) return
    if (this.sessionChanged(a.terminalId, h)) return
    this.checkDelivery(a.terminalId, h)
    if (a.phase === 'thinking' && isCompact(a.prompt)) h.compacting = true
    if (!takesPrompt(a.phase)) return
    if (h.compacting) {
      h.compacting = false
      if (h.owed === null) {
        h.owed = 'again'
        this.persist(a.terminalId, h)
      }
    }
    if (h.owed) void this.flush(a.terminalId)
  }

  /**
   * The card now speaks for another session than the one the role was given
   * to (a /clear, a new session under the same pane): the role ends. A card
   * whose session was not known yet adopts the first one seen.
   */
  private sessionChanged(terminalId: string, h: Held): boolean {
    const now = this.deps.sessionKeyOf(terminalId)
    if (!now) return false
    if (!h.sessionKey) {
      h.sessionKey = now
      this.persist(terminalId, h)
      return false
    }
    if (now === h.sessionKey) return false
    this.sessionEnded(terminalId)
    return true
  }

  /** A message that was accepted but did not go in is owed again, and the badge waits again. */
  private checkDelivery(terminalId: string, h: Held): void {
    const sent = h.sent
    if (!sent || !sent.dispatchId) return
    if (!this.deps.deliveryFailed(sent.dispatchId)) return
    h.sent = null
    h.owed ??= sent.owed
    if (sent.owed === 'first' && !h.role.pending) {
      h.role = { ...h.role, pending: true }
      this.deps.publish(terminalId, h.role)
    }
    this.persist(terminalId, h)
  }

  private async flush(terminalId: string): Promise<void> {
    const h = this.held.get(terminalId)
    if (!h || h.awaitingAttach || !h.owed || this.sending.has(terminalId)) return
    if (!takesPrompt(this.deps.phaseOf(terminalId))) return
    const owed = h.owed
    this.sending.add(terminalId)
    try {
      const message = rolePointerMessage(h.role, h.roleFile, { again: owed === 'again', replaces: h.replaces })
      const dispatchId = await this.deps.send(terminalId, message)
      // Replaced or taken back while it was going in: the new holder decides.
      if (dispatchId === null || this.held.get(terminalId) !== h) return
      h.owed = null
      h.sent = { dispatchId, owed }
      if (h.role.pending) {
        const { pending: _pending, ...given } = h.role
        h.role = given
        this.deps.publish(terminalId, given)
      }
      this.persist(terminalId, h)
    } catch (error) {
      console.error('[roles] the role message did not go in; it waits for the next turn end:', error)
    } finally {
      this.sending.delete(terminalId)
    }
  }
}
