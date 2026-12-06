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
import { roleMessage, rolePointerMessage, type RoleDistillResult, type SavedRole, type SessionRole, type RoleSkill } from '../shared/role'
import type { TerminalActivity, TurnPhase, TurnRecord } from '../shared/turn'
import { distillRole, type Complete } from './role-distill'
import { RoleGiver } from './role-give'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { installRoleSession, removeRoleSession, sweepRoleSessions, type InstalledRole } from './role-session'
import type { ListedRole, RoleSaveResult, RoleStore } from './roles'

/** Harnesses whose agents read files: they get skills by path, every other one inline. */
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
      readsFiles: (id) => this.readsFiles(id),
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
   * harness, a card without a role, or a legacy role (its boot message stays).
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

  /**
   * The first message a recruited card gets when its harness takes no system
   * prompt on its line (Alma, OpenCode, …): a pointer to the role file in its
   * `launch` copy, or the role inline where the harness reads no files.
   */
  bootMessageFor(t: Pick<TerminalNodeData, 'id' | 'command' | 'cwd' | 'role'>): string | null {
    if (!t.role) return null
    const harness = this.deps.harnessOf(t.command)
    if (harness && PROMPT_ON_LINE.has(harness)) return null
    const role = this.deps.roles.get(t.role)
    if (!role || role.legacy) return null
    const installed = this.install(role, t, 'launch')
    if (this.readsFiles(t.id, t.command)) return rolePointerMessage(role, installed.roleFile)
    const skills = installed.skills.map((s) => ({ name: s.name, description: s.description, body: s.body }))
    return roleMessage({ ...role, prompt: installed.prompt }, skills)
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

  /**
   * Start-up: session roles lived in the last run's memory, so their badges
   * go; copies of cards that are gone, or that hold no recruited role, too.
   */
  startup(terminals: readonly Pick<TerminalNodeData, 'id' | 'role' | 'sessionRole'>[]): void {
    for (const t of terminals) if (t.sessionRole) this.deps.setSessionRole(t.id, null)
    const keep = new Set(terminals.filter((t) => t.role).map((t) => t.id))
    for (const t of terminals) removeRoleSession(t.id, 'given', this.deps.sessionsRoot)
    sweepRoleSessions((id) => keep.has(id), this.deps.sessionsRoot)
  }

  private install(role: SavedRole, t: Pick<TerminalNodeData, 'id' | 'cwd'>, slot: 'launch' | 'given'): InstalledRole {
    return installRoleSession(role, this.deps.roles.skillsOf(role), { terminalId: t.id, cwd: t.cwd }, slot, this.deps.sessionsRoot)
  }

  private readsFiles(terminalId: string, command?: string): boolean {
    const cmd = command ?? this.deps.terminal(terminalId)?.command ?? ''
    const harness = this.deps.harnessOf(cmd)
    return harness !== null && READS_FILES.has(harness)
  }

  private require(nameOrId: string): ListedRole {
    const role = this.deps.roles.get(nameOrId)
    if (!role) throw new Error(`No saved role "${nameOrId}". See them with: cookrew role list`)
    return role
  }
}
