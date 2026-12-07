// SAVED ROLES v2 (~/.cookrew/roles/<id>/): a distilled prompt plus skills
// (src/shared/role.ts). Each role is a folder that is also a Claude Code
// plugin, so a Claude agent recruited with it loads its skills natively
// (--plugin-dir, harness-launch.ts):
//
//   <id>/role.json                      the role (no skill bodies)
//   <id>/prompt.md                      the prompt, for a person to read
//   <id>/skills/<name>/SKILL.md         each skill
//   <id>/.claude-plugin/plugin.json     the plugin manifest
//
// Pre-v2 roles (`<slug>.json`: a raw first prompt, a preset and a command)
// are still listed and still recruit, as kind executor with no skills; they
// are only rewritten as v2 when they are saved again. `sessions/` holds the
// retired checkpoint session copies and is not a role.
//
// Nothing is written that the secret scan objects to: a save with a
// credential-shaped string, or a value this Mac holds sealed, is REFUSED and
// says where, so the person removes it instead of saving "[redacted]".

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { maskHome, scanText } from './preset-scrub'
import type { AgentRole } from '../shared/model'
import {
  ROLE_SCHEMA,
  parseRoleDraft,
  renderSkillMd,
  roleId,
  skillMdBody,
  type RoleDraft,
  type RoleFinding,
  type RoleKind,
  type RoleSkill,
  type SavedRole
} from '../shared/role'

/** @deprecated pre-v2 file stem; kept for callers of the legacy JSON files. */
export function roleSlug(name: string): string {
  return roleId(name)
}

export interface RoleStoreDeps {
  /** The value scrubber (scrub.ts): sealed secrets and env values. Identity when absent. */
  scrubValues?: (text: string) => string
  now?: () => number
}

export type RoleSaveResult =
  | { ok: true; role: SavedRole; replaced: boolean }
  | { ok: false; error: string; findings: RoleFinding[] }

/** A role as the React renderer's pickers read it (AgentRole), with v2 on top. */
export type ListedRole = SavedRole & Pick<AgentRole, 'preset' | 'command' | 'rolePrompt'>

const ROLE_FILE = 'role.json'
const RESERVED = new Set(['sessions'])

/** Every text field of a draft, named as the preview names it. */
function fieldsOf(draft: RoleDraft): [string, string][] {
  return [
    ['name', draft.name],
    ['summary', draft.summary],
    ['prompt', draft.prompt],
    ['source · agent', draft.source?.agent ?? ''],
    ['source · preset', draft.source?.preset ?? ''],
    ...draft.skills.map((s): [string, string] => [`skill ${s.name} · name`, s.name]),
    ...draft.skills.flatMap((s): [string, string][] => [
      [`skill ${s.name} · description`, s.description],
      [`skill ${s.name} · body`, s.body]
    ])
  ]
}

/** The draft with the owner's home masked in every text field. */
export function maskDraft(draft: RoleDraft): RoleDraft {
  return {
    ...draft,
    name: maskHome(draft.name),
    summary: maskHome(draft.summary),
    prompt: maskHome(draft.prompt),
    skills: draft.skills.map((s) => ({ ...s, description: maskHome(s.description), body: maskHome(s.body) }))
  }
}

/**
 * What would stop this draft from being saved: a credential by its shape
 * (preset-scrub's patterns, the publish gate's), or a value the scrubber
 * would redact (a sealed secret, a token this Mac holds).
 */
export function draftFindings(draft: RoleDraft, scrubValues: (text: string) => string = (t) => t): RoleFinding[] {
  const out: RoleFinding[] = []
  for (const [where, text] of fieldsOf(draft)) {
    out.push(...scanText(where, text))
    if (text && scrubValues(text) !== text && !out.some((f) => f.where === where)) {
      out.push({ where, kind: 'sealed-value' })
    }
  }
  return out
}

/** A skill name that is safe as a folder: what skillName produces, nothing else (no dots, no slashes). */
const SAFE_SKILL = /^[a-z0-9][a-z0-9-]{0,63}$/

/** An old role file's kind, read only so the field survives a rewrite untouched; never used or shown. */
function isKind(v: unknown): v is RoleKind {
  return v === 'coordinator' || v === 'orchestrator' || v === 'executor'
}

export class RoleStore {
  private readonly scrubValues: (text: string) => string
  private readonly now: () => number

  constructor(
    readonly dir = path.join(cookrewHome(), 'roles'),
    deps: RoleStoreDeps = {}
  ) {
    this.scrubValues = deps.scrubValues ?? ((t) => t)
    this.now = deps.now ?? Date.now
  }

  /** Every saved role, v2 and legacy, by name. A v2 role hides a legacy one of the same name. */
  list(): ListedRole[] {
    if (!existsSync(this.dir)) return []
    const v2: SavedRole[] = []
    const legacy: ListedRole[] = []
    for (const entry of readdirSync(this.dir)) {
      if (RESERVED.has(entry) || entry.startsWith('.')) continue
      const full = path.join(this.dir, entry)
      if (entry.endsWith('.json')) {
        const role = this.readLegacy(full)
        if (role) legacy.push(role)
      } else if (this.isDir(full)) {
        const role = this.readV2(full)
        if (role) v2.push(role)
      }
    }
    const names = new Set(v2.map((r) => r.name.toLowerCase()))
    return [...v2.map((r) => this.listed(r)), ...legacy.filter((r) => !names.has(r.name.toLowerCase()))].sort((a, b) =>
      a.name.localeCompare(b.name)
    )
  }

  /** By id or by name (case-insensitive). */
  get(nameOrId: string): ListedRole | undefined {
    const key = nameOrId.trim().toLowerCase()
    if (!key) return undefined
    const all = this.list()
    return all.find((r) => r.id === key) ?? all.find((r) => r.name.toLowerCase() === key)
  }

  /** Where a skill's SKILL.md is. */
  skillPath(role: SavedRole, name: string): string {
    return path.join(role.dir, 'skills', name, 'SKILL.md')
  }

  /** The role with its skills' bodies, for the preview and for a harness that reads no files. */
  skillsOf(role: SavedRole): RoleSkill[] {
    return role.skills.map((s) => {
      try {
        return { ...s, body: skillMdBody(readFileSync(this.skillPath(role, s.name), 'utf8')) }
      } catch (error) {
        console.error(`[roles] skill ${s.name} of ${role.name} is unreadable:`, error)
        return { ...s, body: '' }
      }
    })
  }

  /** The role as a draft again (edit, then save over it). */
  draftOf(role: SavedRole): RoleDraft {
    return {
      name: role.name,
      summary: role.summary,
      prompt: role.prompt,
      skills: this.skillsOf(role),
      ...(role.source ? { source: role.source } : {})
    }
  }

  /**
   * Save a draft: validated, home masked, scanned, then written whole or not
   * at all. Same name replaces the role (the preview says so first).
   */
  save(input: unknown): RoleSaveResult {
    const parsed = parseRoleDraft(input)
    if (!parsed.ok) return { ok: false, error: parsed.error, findings: [] }
    const draft = maskDraft(parsed.value)
    const findings = draftFindings(draft, this.scrubValues)
    if (findings.length > 0) {
      const list = findings.map((f) => `${f.where} (${f.kind})`).join(', ')
      return { ok: false, error: `Not saved: it holds what looks like a secret in ${list}. Remove it and save again.`, findings }
    }
    const id = roleId(draft.name)
    const final = path.join(this.dir, id)
    const replaced = existsSync(final) || existsSync(path.join(this.dir, `${id}.json`)) || this.get(draft.name) !== undefined
    const staging = path.join(this.dir, `.${id}.${process.pid}.${this.now()}`)
    const role: Omit<SavedRole, 'dir'> = {
      schema: ROLE_SCHEMA,
      id,
      name: draft.name,
      summary: draft.summary,
      prompt: draft.prompt,
      skills: draft.skills.map(({ name, description }) => ({ name, description })),
      ...(draft.source ? { source: draft.source } : {}),
      savedAt: this.now()
    }
    try {
      mkdirSync(path.join(staging, '.claude-plugin'), { recursive: true })
      writeFileSync(path.join(staging, ROLE_FILE), JSON.stringify(role, null, 2), 'utf8')
      writeFileSync(path.join(staging, 'prompt.md'), `${draft.prompt}\n`, 'utf8')
      writeFileSync(
        path.join(staging, '.claude-plugin', 'plugin.json'),
        JSON.stringify({ name: id, description: draft.summary || draft.name, version: '1.0.0' }, null, 2),
        'utf8'
      )
      for (const skill of draft.skills) {
        mkdirSync(path.join(staging, 'skills', skill.name), { recursive: true })
        writeFileSync(path.join(staging, 'skills', skill.name, 'SKILL.md'), renderSkillMd(skill), 'utf8')
      }
      this.swapIn(staging, final)
      this.dropLegacy(draft.name, id)
    } catch (error) {
      rmSync(staging, { recursive: true, force: true })
      console.error('[roles] save failed:', error)
      return { ok: false, error: `The role could not be written: ${(error as Error).message}`, findings: [] }
    }
    return { ok: true, role: { ...role, dir: final }, replaced }
  }

  delete(nameOrId: string): boolean {
    const role = this.get(nameOrId)
    if (!role) return false
    try {
      if (role.legacy) rmSync(path.join(this.dir, `${role.id}.json`), { force: true })
      else rmSync(role.dir, { recursive: true, force: true })
      return true
    } catch (error) {
      console.error('Failed to delete role:', error)
      return false
    }
  }

  /** The new folder takes the old one's place; the old one goes only once the new one is in. */
  private swapIn(staging: string, final: string): void {
    mkdirSync(this.dir, { recursive: true })
    if (!existsSync(final)) {
      renameSync(staging, final)
      return
    }
    const old = `${final}.old-${this.now()}`
    renameSync(final, old)
    try {
      renameSync(staging, final)
    } catch (error) {
      renameSync(old, final)
      throw error
    }
    rmSync(old, { recursive: true, force: true })
  }

  /** A legacy file of the same name, once its v2 role is written. */
  private dropLegacy(name: string, id: string): void {
    for (const entry of existsSync(this.dir) ? readdirSync(this.dir) : []) {
      if (!entry.endsWith('.json')) continue
      const full = path.join(this.dir, entry)
      const legacy = this.readLegacy(full)
      if (legacy && (legacy.id === id || legacy.name.toLowerCase() === name.toLowerCase())) rmSync(full, { force: true })
    }
  }

  private listed(role: SavedRole): ListedRole {
    return {
      ...role,
      preset: role.source?.preset ?? '',
      command: '',
      rolePrompt: role.prompt
    }
  }

  private isDir(full: string): boolean {
    try {
      return statSync(full).isDirectory()
    } catch {
      return false
    }
  }

  private readV2(dir: string): SavedRole | null {
    const file = path.join(dir, ROLE_FILE)
    try {
      if (!existsSync(file)) return null
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
      if (raw.schema !== ROLE_SCHEMA || typeof raw.name !== 'string' || typeof raw.prompt !== 'string') return null
      // A role.json is a file anyone could have edited: a skill whose name is not a plain
      // folder name (../, a slash) is dropped, so no path is ever built from it.
      const skills = Array.isArray(raw.skills)
        ? raw.skills.filter(
            (s): s is { name: string; description: string } =>
              typeof s === 'object' &&
              s !== null &&
              typeof (s as { name?: unknown }).name === 'string' &&
              SAFE_SKILL.test((s as { name: string }).name) &&
              typeof (s as { description?: unknown }).description === 'string'
          )
        : []
      return {
        schema: ROLE_SCHEMA,
        id: path.basename(dir),
        name: raw.name,
        // The deprecated fields of a role saved before 2026-12-07; kept on read so a rewrite doesn't drop them, never written anew.
        ...(isKind(raw.kind) ? { kind: raw.kind } : {}),
        ...(isKind(raw.kind) && raw.kind === 'coordinator' && (raw.lane === 'test' || raw.lane === 'release') ? { lane: raw.lane } : {}),
        summary: typeof raw.summary === 'string' ? raw.summary : '',
        prompt: raw.prompt,
        skills: skills.map(({ name, description }) => ({ name, description })),
        ...(typeof raw.source === 'object' && raw.source !== null ? { source: raw.source as SavedRole['source'] } : {}),
        savedAt: typeof raw.savedAt === 'number' ? raw.savedAt : 0,
        dir
      }
    } catch (error) {
      console.error('Failed to read role:', error)
      return null
    }
  }

  /** A pre-v2 file: it keeps the preset and the exact command it was saved with. */
  private readLegacy(file: string): ListedRole | null {
    try {
      const r = JSON.parse(readFileSync(file, 'utf8')) as Partial<AgentRole>
      if (typeof r.name !== 'string' || typeof r.rolePrompt !== 'string') return null
      return {
        schema: ROLE_SCHEMA,
        id: path.basename(file, '.json'),
        name: r.name,
        summary: '',
        prompt: r.rolePrompt,
        skills: [],
        ...(typeof r.preset === 'string' ? { source: { agent: '', preset: r.preset, turns: { from: 0, to: 0 }, distilledAt: 0 } } : {}),
        savedAt: typeof r.savedAt === 'number' ? r.savedAt : 0,
        legacy: true,
        dir: this.dir,
        preset: typeof r.preset === 'string' ? r.preset : '',
        command: typeof r.command === 'string' ? r.command : '',
        rolePrompt: r.rolePrompt
      }
    } catch (error) {
      console.error('Failed to read role file:', error)
      return null
    }
  }
}
