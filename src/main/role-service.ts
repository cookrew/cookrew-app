// SAVED ROLES v2, the daemon's one door (index.ts wires it to IPC, the owner
// link, the mobile API and the CLI socket):
//
//   distill(card)  → a draft and its findings (role-distill.ts); nothing saved
//   save(draft)    → refused on a secret (roles.ts)
//   give(role, card) → this session only, queued while busy (role-give.ts)
//   launchFor(card)  → the recruited role on the card's launch line (harness-launch.ts)
//
// Installed per session, never globally (role-session.ts).

import type { HarnessId } from '../shared/harness-catalog'
import type { TerminalNodeData } from '../shared/model'
import { roleBootMessage, rolePointerMessage, type RoleDistillResult, type SavedRole, type SessionRole, type RoleSkill } from '../shared/role'
import type { TerminalActivity, TurnPhase, TurnRecord } from '../shared/turn'
import { distillRole, type Complete } from './role-distill'
import { ROLE_DELIVERY_UNSUPPORTED, RoleGiver } from './role-give'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expandPlaceholders, installRoleSession, readGivenRoleState, removeRoleSession, sweepRoleSessions, writeGivenRoleState, type InstalledRole } from './role-session'
import type { ListedRole, RoleSaveResult, RoleStore } from './roles'

/** Harnesses whose agents can read the role and skills from session files. */
const READS_FILES: ReadonlySet<HarnessId> = new Set(['claude', 'codex', 'opencode', 'pi', 'agy', 'devin', 'alma'])

/** Harnesses that take a system prompt on their launch line (harness-launch.ts). */
const PROMPT_ON_LINE: ReadonlySet<HarnessId> = new Set(['claude', 'codex'])

export interface RoleServiceDeps {
  roles: RoleStore
  /** A terminal card anywhere on this machine. */
  terminal(terminalId: string): TerminalNodeData | null
  harnessOf(command: string): HarnessId | null
  phaseOf(terminalId: string): TurnPhase | null
  /** The harness session the card is bound to (role-give.ts: the role belongs to it). */
  sessionKeyOf(terminalId: string): string | null
  turnsOf(terminalId: string): Promise<readonly TurnRecord[]>
  /** Submit a prompt to the agent: its dispatch id ('' when none), null when refused (busy). */
  send(terminalId: string, text: string): Promise<string | null>
  /** The dispatch was accepted but did not go in (failed, interrupted). */
  deliveryFailed(dispatchId: string): boolean
  /** Mirror the session role onto the card (the dashed badge). */
  setSessionRole(terminalId: string, role: SessionRole | null): void
  scrub(text: string): string
  /** The headless completion, or null when no harness can distill here. */
  completer(): Complete | null
  sessionsRoot?: string
  now?: () => number
}

/** A role as the detail view and the review sheet show it: prompt AND skills. */
export interface RoleDetail {
  role: ListedRole
  skills: RoleSkill[]
}

function readText(file: string): string {
  try {
    return readFileSync(file, 'utf8').trim()
  } catch {
    return ''
  }
}

export class RoleService {
  readonly giver: RoleGiver
  private readonly now: () => number

  constructor(private readonly deps: RoleServiceDeps) {
    this.now = deps.now ?? Date.now
    const root = deps.sessionsRoot
    this.giver = new RoleGiver({
      cardOf: (id) => {
        const t = deps.terminal(id)
        return t ? { cwd: t.cwd, agent: t.command.trim().length > 0 } : null
      },
      phaseOf: (id) => deps.phaseOf(id),
      sessionKeyOf: (id) => deps.sessionKeyOf(id),
      skillsOf: (role) => deps.roles.skillsOf(role),
      install: (role, skills, card) => installRoleSession(role, skills, card, 'given', root),
      uninstall: (id) => removeRoleSession(id, 'given', root),
      readsFiles: (id) => this.supportsDelivery(deps.terminal(id)?.command ?? ''),
      persist: (id, state) => writeGivenRoleState(id, state, root),
      send: (id, text) => deps.send(id, text),
      deliveryFailed: (dispatchId) => deps.deliveryFailed(dispatchId),
      publish: (id, role) => deps.setSessionRole(id, role),
      now: this.now
    })
  }

  list(): ListedRole[] {
    return this.deps.roles.list()
  }

  /** The role with its skills' bodies (role show, the detail view). */
  show(nameOrId: string): RoleDetail {
    const role = this.require(nameOrId)
    return { role, skills: this.deps.roles.skillsOf(role) }
  }

  async distill(terminalId: string): Promise<RoleDistillResult> {
    const t = this.deps.terminal(terminalId)
    if (!t) throw new Error('That card is not an agent on this machine.')
    if (!t.command.trim()) throw new Error('A plain shell has no record to make a role from.')
    const complete = this.deps.completer()
    if (!complete) throw new Error('Making a role needs Claude Code or Codex installed on this machine.')
    return distillRole({
      agent: t.name,
      preset: t.preset,
      turns: await this.deps.turnsOf(terminalId),
      cwd: t.cwd,
      scrub: this.deps.scrub,
      complete,
      now: this.now
    })
  }

  save(draft: unknown): RoleSaveResult {
    return this.deps.roles.save(draft)
  }

  /**
   * The pre-v2 door (`cookrew role save "Agent" "Role" --prompt`, role:save):
   * a hand-written role, prompt only, scanned like any other.
   */
  saveWritten(input: { nodeId: string; name: string; rolePrompt: string }): RoleSaveResult {
    const t = this.deps.terminal(input.nodeId)
    if (!t || !t.command.trim()) {
      return { ok: false, error: 'Only agent terminals can be saved as roles (this is a plain shell)', findings: [] }
    }
    return this.deps.roles.save({
      name: input.name,
      kind: 'executor',
      summary: '',
      prompt: input.rolePrompt,
      skills: [],
      source: { agent: t.name, preset: t.preset, turns: { from: 0, to: 0 }, distilledAt: this.now() }
    })
  }

  delete(nameOrId: string): boolean {
    return this.deps.roles.delete(nameOrId)
  }

  give(nameOrId: string, terminalId: string): Promise<SessionRole> {
    return this.giver.give(this.require(nameOrId), terminalId)
  }

  takeBack(terminalId: string): boolean {
    return this.giver.clear(terminalId)
  }

  /**
   * The recruited role on a card's launch line, for a harness that takes it
   * there (Claude, Codex): installed into the card's `launch` slot, with
   * `system.md` = the role file then the board's prompt (Claude reads it with
   * --append-system-prompt-file), and a one-line pointer for Codex's
   * developer_instructions. Only paths ride the line. Null for any other
   * harness, a card without a role, or a legacy role (delivered at boot).
   */
  launchFor(
    t: Pick<TerminalNodeData, 'id' | 'command' | 'cwd' | 'role'>,
    boardPrompt?: string
  ): { systemFile: string; pluginDir: string; pointer: string } | null {
    if (!t.role) return null
    const harness = this.deps.harnessOf(t.command)
    if (!harness || !PROMPT_ON_LINE.has(harness)) return null
    const role = this.deps.roles.get(t.role)
    if (!role || role.legacy) return null
    try {
      const installed = this.install(role, t, 'launch')
      const systemFile = path.join(installed.dir, 'system.md')
      const roleText = readText(installed.roleFile)
      writeFileSync(systemFile, `${[roleText, boardPrompt].filter(Boolean).join('\n\n')}\n`, 'utf8')
      const pointer = `Your role "${role.name}" for this session is in ${installed.roleFile}: read it before your first task and follow it.`
      return { systemFile, pluginDir: installed.dir, pointer }
    } catch (error) {
      console.error('[roles] the recruited role could not be installed for this spawn:', error)
      return null
    }
  }

  assertDelivery(command: string): void {
    if (!this.supportsDelivery(command)) throw new Error(ROLE_DELIVERY_UNSUPPORTED)
  }

  /**
   * The first message a NEW role session is given: the role itself — kind,
   * lane, prompt and each skill by path — for every harness whose launch line
   * does not already carry it. Claude is the exception: its system prompt file
   * holds the whole role from process start (launchFor), so a message would
   * only repeat it; a legacy role has no such file and gets the message too.
   * Typed into the pane, so the prompt never reaches argv or the stored
   * launch command.
   */
  bootMessageFor(t: Pick<TerminalNodeData, 'id' | 'command' | 'cwd' | 'role'>): string | null {
    if (!t.role) return null
    const role = this.deps.roles.get(t.role)
    if (!role) return null
    this.assertDelivery(t.command)
    const harness = this.deps.harnessOf(t.command)
    if (!role.legacy && harness === 'claude') return null
    const installed = this.install(role, t, 'launch')
    const skills = this.deps.roles.skillsOf(role).map((s) => ({
      name: s.name,
      description: expandPlaceholders(s.description, t.cwd),
      path: path.join(installed.dir, 'skills', s.name, 'SKILL.md')
    }))
    return roleBootMessage({ ...role, prompt: expandPlaceholders(role.prompt, t.cwd) }, skills, installed.roleFile)
  }

  /** A pane was started: a new session ends the session role; a resume or reattach of the same one keeps it. */
  spawned(terminalId: string, newProcess: boolean, launchLine: string): void {
    this.giver.spawned(terminalId, newProcess, launchLine)
  }

  /** The card is gone: its roles and every copy go with it. */
  removed(terminalId: string): void {
    this.giver.sessionEnded(terminalId)
    removeRoleSession(terminalId, undefined, this.deps.sessionsRoot)
  }

  onActivity(a: TerminalActivity): void {
    this.giver.onActivity(a)
  }

  compacted(terminalId: string): void {
    this.giver.compacted(terminalId)
  }

  /** Restore durable assignments. A pane must reattach or resume before any queued pointer can go out. */
  startup(terminals: readonly Pick<TerminalNodeData, 'id' | 'role' | 'sessionRole'>[]): void {
    const keep = new Set(terminals.filter((t) => t.role).map((t) => t.id))
    for (const t of terminals) {
      const assignment = readGivenRoleState(t.id, this.deps.sessionsRoot)
      const command = this.deps.terminal(t.id)?.command ?? ''
      if (assignment && this.supportsDelivery(command)) {
        this.giver.restore(t.id, assignment)
        keep.add(t.id)
      } else {
        if (t.sessionRole) this.deps.setSessionRole(t.id, null)
        removeRoleSession(t.id, 'given', this.deps.sessionsRoot)
      }
    }
    sweepRoleSessions((id) => keep.has(id), this.deps.sessionsRoot)
  }

  private install(role: SavedRole, t: Pick<TerminalNodeData, 'id' | 'cwd'>, slot: 'launch' | 'given'): InstalledRole {
    return installRoleSession(role, this.deps.roles.skillsOf(role), { terminalId: t.id, cwd: t.cwd }, slot, this.deps.sessionsRoot)
  }

  private supportsDelivery(command: string): boolean {
    const harness = this.deps.harnessOf(command)
    return harness !== null && READS_FILES.has(harness)
  }

  private require(nameOrId: string): ListedRole {
    const role = this.deps.roles.get(nameOrId)
    if (!role) throw new Error(`No saved role "${nameOrId}". See them with: cookrew role list`)
    return role
  }
}
