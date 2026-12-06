// A ROLE IS INSTALLED FOR ONE SESSION, NEVER GLOBALLY (owner 2026-12-06:
// "prompt & skills are installed temporarily, not globally"). Giving a role to
// an agent, or recruiting one with it, copies the role out of the library
// (~/.cookrew/roles, which no harness reads) into a folder of that card's own:
//
//   ~/.cookrew/role-sessions/<terminalId>/<slot>/ROLE.md        the whole role: what the agent is pointed at
//   ~/.cookrew/role-sessions/<terminalId>/<slot>/prompt.md
//   ~/.cookrew/role-sessions/<terminalId>/<slot>/skills/<name>/SKILL.md
//   ~/.cookrew/role-sessions/<terminalId>/<slot>/.claude-plugin/plugin.json
//
// Two slots, so neither overwrites the other: `launch` is the role a card was
// recruited with (rebuilt at each spawn, named on its launch line), `given` is
// one dropped on it for this session (role-give.ts).
//
// Everything the agent is told points into this copy, so editing or deleting
// the role in the library never changes a running session. Nothing is ever
// written to a harness's global place (~/.claude/skills, ~/.codex,
// ~/.agents/skills, ~/.config/alma, a repo's .claude/ or AGENTS.md). The copy
// goes when the session ends: the card closes, or it starts a new session.
//
// The library keeps paths as placeholders ({{home}}, {{dir0}}, preset-scrub.ts);
// the copy gets them back for THIS card: the owner's home and the card's folder.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { HOME_PLACEHOLDER, PLACEHOLDER_PREFIX } from './preset-scrub'
import { ROLE_FILE_NAME, ROLE_KINDS, renderSkillMd, roleSystemPrompt, type RoleSkill, type SavedRole, type SessionRole } from '../shared/role'

export function roleSessionsDir(base: string = cookrewHome()): string {
  return path.join(base, 'role-sessions')
}

export type RoleSlot = 'launch' | 'given'

/** A skill name safe as a folder (roles.ts · SAFE_SKILL): anything else is refused, never joined into a path. */
const SAFE_SKILL = /^[a-z0-9][a-z0-9-]{0,63}$/

/** A card's own folder: only ids that are plain tokens make one. */
function sessionDir(root: string, terminalId: string, slot?: RoleSlot): string {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(terminalId)) throw new Error(`Not a card id: ${terminalId}`)
  return slot ? path.join(root, terminalId, slot) : path.join(root, terminalId)
}

/** {{home}} and {{dir0}} back to this card's real paths; other {{dirN}} stay (their workdirs are not this card's). */
export function expandPlaceholders(text: string, cwd: string, home: string = homedir()): string {
  return text.split(`${PLACEHOLDER_PREFIX}0}}`).join(cwd).split(HOME_PLACEHOLDER).join(home)
}

export interface InstalledRole {
  dir: string
  /** ROLE.md: the kind, the prompt and the skills by path, as one file. */
  roleFile: string
}

/**
 * Copy the role into the card's session folder, replacing whatever role it
 * held there (one session role per card).
 */
export function installRoleSession(
  role: SavedRole,
  skills: readonly RoleSkill[],
  card: { terminalId: string; cwd: string },
  slot: RoleSlot,
  root: string = roleSessionsDir()
): InstalledRole {
  const dir = sessionDir(root, card.terminalId, slot)
  for (const s of skills) {
    if (!SAFE_SKILL.test(s.name)) throw new Error(`Not a skill name: ${JSON.stringify(s.name)}`)
  }
  // Written aside and swapped in whole: a running agent (a reattach re-installs its
  // launch copy) never finds the folder half written or missing.
  const final = dir
  const staging = `${dir}.new-${process.pid}-${Date.now()}`
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(path.join(staging, '.claude-plugin'), { recursive: true })
  const into = (...parts: string[]): string => path.join(staging, ...parts)
  const at = (...parts: string[]): string => path.join(final, ...parts)
  const expand = (text: string): string => expandPlaceholders(text, card.cwd)
  const prompt = expand(role.prompt)
  writeFileSync(into('prompt.md'), `${prompt}\n`, 'utf8')
  writeFileSync(
    into('.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: role.id, description: role.summary || role.name, version: '1.0.0' }, null, 2),
    'utf8'
  )
  const index = skills.map((skill) => {
    const { name } = skill
    const description = expand(skill.description)
    mkdirSync(into('skills', name), { recursive: true })
    writeFileSync(into('skills', name, 'SKILL.md'), renderSkillMd({ name, description, body: expand(skill.body) }), 'utf8')
    return { name, description, path: at('skills', name, 'SKILL.md') }
  })
  writeFileSync(into(ROLE_FILE_NAME), `${roleSystemPrompt({ ...role, prompt }, index)}\n`, 'utf8')
  const old = `${final}.old-${process.pid}-${Date.now()}`
  if (existsSync(final)) renameSync(final, old)
  renameSync(staging, final)
  rmSync(old, { recursive: true, force: true })
  return { dir: final, roleFile: at(ROLE_FILE_NAME) }
}

type RoleDelivery = 'first' | 'again'

/** Only the binding and delivery state live alongside ROLE.md. */
export interface GivenRoleState {
  role: SessionRole
  sessionKey: string | null
  owed: RoleDelivery | null
  sent: { dispatchId: string; owed: RoleDelivery } | null
  replaces?: string
}

export function writeGivenRoleState(terminalId: string, state: GivenRoleState, root = roleSessionsDir()): void {
  const file = path.join(sessionDir(root, terminalId, 'given'), 'assignment.json')
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 })
  renameSync(tmp, file)
}

export function readGivenRoleState(terminalId: string, root = roleSessionsDir()): (GivenRoleState & { roleFile: string }) | null {
  try {
    const dir = sessionDir(root, terminalId, 'given')
    const roleFile = path.join(dir, ROLE_FILE_NAME)
    if (!existsSync(roleFile)) return null
    const state = JSON.parse(readFileSync(path.join(dir, 'assignment.json'), 'utf8')) as GivenRoleState
    // A null session key is a role given before its session was bound: the reattach adopts it (role-give.ts).
    if ((state.sessionKey !== null && (typeof state.sessionKey !== 'string' || !state.sessionKey)) ||
        typeof state.role?.roleId !== 'string' || typeof state.role.name !== 'string' ||
        !ROLE_KINDS.includes(state.role.kind) || !Number.isFinite(state.role.givenAt) ||
        (state.role.pending !== undefined && state.role.pending !== true) ||
        (state.owed !== null && state.owed !== 'first' && state.owed !== 'again') ||
        (state.replaces !== undefined && typeof state.replaces !== 'string') ||
        (state.sent !== null && (typeof state.sent?.dispatchId !== 'string' ||
          (state.sent.owed !== 'first' && state.sent.owed !== 'again')))) return null
    return { ...state, roleFile }
  } catch {
    return null
  }
}

/** The card's session copy (one slot, or all of them), gone. Quiet when there is none. */
export function removeRoleSession(terminalId: string, slot?: RoleSlot, root: string = roleSessionsDir()): void {
  try {
    rmSync(sessionDir(root, terminalId, slot), { recursive: true, force: true })
    if (slot) rmdirSync(sessionDir(root, terminalId))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTEMPTY') console.error('[roles] could not remove a session copy:', error)
  }
}

/** Start-up: every copy whose card is gone. Returns the ids removed. */
export function sweepRoleSessions(live: (terminalId: string) => boolean, root: string = roleSessionsDir()): string[] {
  if (!existsSync(root)) return []
  const gone = readdirSync(root).filter((id) => !id.startsWith('.') && !live(id))
  for (const id of gone) rmSync(path.join(root, id), { recursive: true, force: true })
  return gone
}
