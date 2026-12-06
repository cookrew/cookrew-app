// SAVED ROLES v2 (owner 2026-12-06): a role is DISTILLED from an agent's own
// record, not snapshotted from a checkpoint. It is a scrubbed prompt plus one
// or more skills (SKILL.md, the make-skill shape) and a kind, so it can be
// handed to any agent: dropped on one, that session takes it on; dropped on
// empty canvas, a new agent is recruited with it.
//
// Shared because main writes and checks it, and the native UI and the CLI
// show and edit the same shape. Pure: no fs, no clock.

export const ROLE_SCHEMA = 'cookrew.role/2' as const

/** The three kinds the TODO board knows (todo-board.ts · boardPrompt). */
export const ROLE_KINDS = ['coordinator', 'orchestrator', 'executor'] as const
export type RoleKind = (typeof ROLE_KINDS)[number]

/** The lanes a coordinator follows on the board. */
export const ROLE_LANES = ['test', 'release'] as const
export type RoleLane = (typeof ROLE_LANES)[number]

/** Size limits: a role is a brief, not a transcript. */
export const ROLE_LIMITS = {
  name: 48,
  summary: 160,
  prompt: 8_000,
  skills: 6,
  skillName: 64,
  skillDescription: 400,
  skillBody: 12_000
} as const

export interface RoleSkill {
  /** kebab-case, the SKILL.md `name` and its folder. */
  name: string
  /** When to use it: what a harness shows before it reads the body. */
  description: string
  /** The SKILL.md body (markdown, no frontmatter). */
  body: string
}

/** Where a role came from: the agent and the turns it was distilled from. */
export interface RoleSource {
  agent: string
  /** The preset the agent ran (a recruit with this role starts on it). */
  preset: string
  turns: { from: number; to: number }
  distilledAt: number
}

/** What the distiller returns and the preview edits. Nothing on disk yet. */
export interface RoleDraft {
  name: string
  kind: RoleKind
  lane?: RoleLane
  summary: string
  prompt: string
  skills: RoleSkill[]
  source?: RoleSource
}

/** A secret the scan found: which field, which credential shape. */
export interface RoleFinding {
  where: string
  kind: string
}

/** A saved role as listed: the skills' bodies stay on disk. */
export interface SavedRole {
  schema: typeof ROLE_SCHEMA
  id: string
  name: string
  kind: RoleKind
  lane?: RoleLane
  summary: string
  prompt: string
  skills: { name: string; description: string }[]
  source?: RoleSource
  savedAt: number
  /** Read from a pre-v2 `<slug>.json` (prompt only, no skills). */
  legacy?: true
  /** The role's folder; skills are at `<dir>/skills/<name>/SKILL.md`. */
  dir: string
}

/** A distill answer: a draft for the preview, with what the scan found. */
export interface RoleDistillResult {
  draft: RoleDraft
  findings: RoleFinding[]
}

/** The session role an agent holds (dashed badge) or waits for. */
export interface SessionRole {
  roleId: string
  name: string
  kind: RoleKind
  /** Queued: the agent was busy, the role goes in when its turn ends. */
  pending?: true
  givenAt: number
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

const isKind = (v: unknown): v is RoleKind => typeof v === 'string' && (ROLE_KINDS as readonly string[]).includes(v)
const isLane = (v: unknown): v is RoleLane => typeof v === 'string' && (ROLE_LANES as readonly string[]).includes(v)

/**
 * kebab-case [a-z0-9-], as Agent Skills and Claude plugin names require
 * (`/<role>:<skill>`): spaces, slashes and dots become dashes. A name with
 * no Latin letters left (a Chinese name) gets a stable `skill-<hash>`; ''
 * only for an empty name.
 */
export function skillName(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, ROLE_LIMITS.skillName)
    .replace(/-+$/g, '')
  if (slug.length >= 2) return slug
  return raw.trim() ? `skill-${fnv(raw.trim())}` : ''
}

/** One line: newlines folded, trimmed, capped. */
function oneLine(raw: string, max: number): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, max)
}

/** 32-bit FNV-1a, hex: a stable short id for names that slug to nothing. */
function fnv(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/**
 * The role's folder name. A name with no Latin letters (most Chinese names)
 * would slug to nothing and every such role would share one folder, so it
 * gets a stable hash of the name instead.
 */
export function roleId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return slug.length >= 2 ? slug : `role-${fnv(name.trim())}`
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * A draft from untrusted JSON (a model's answer, a UI edit, an HTTP body):
 * normalised and capped, refused when the parts a role cannot do without are
 * missing. Skill names are made kebab-case and de-duplicated.
 */
export function parseRoleDraft(value: unknown): ParseResult<RoleDraft> {
  if (typeof value !== 'object' || value === null) return { ok: false, error: 'A role must be an object' }
  const v = value as Record<string, unknown>
  const name = oneLine(str(v.name), ROLE_LIMITS.name)
  if (!name) return { ok: false, error: 'A role needs a name' }
  const prompt = str(v.prompt).trim()
  if (!prompt) return { ok: false, error: 'A role needs a prompt' }
  if (prompt.length > ROLE_LIMITS.prompt) {
    return { ok: false, error: `The prompt is ${prompt.length} characters; a role keeps it under ${ROLE_LIMITS.prompt}` }
  }
  const kind = isKind(v.kind) ? v.kind : 'executor'
  const lane = kind === 'coordinator' && isLane(v.lane) ? v.lane : undefined
  const rawSkills = Array.isArray(v.skills) ? v.skills : []
  if (rawSkills.length > ROLE_LIMITS.skills) {
    return { ok: false, error: `A role carries at most ${ROLE_LIMITS.skills} skills` }
  }
  const skills: RoleSkill[] = []
  const seen = new Set<string>()
  for (const [i, raw] of rawSkills.entries()) {
    const s = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    const sName = skillName(str(s.name))
    const description = oneLine(str(s.description), ROLE_LIMITS.skillDescription)
    const body = str(s.body).trim()
    if (!sName) return { ok: false, error: `Skill ${i + 1} needs a name` }
    if (seen.has(sName)) return { ok: false, error: `Two skills are named "${sName}"` }
    if (!description) return { ok: false, error: `Skill "${sName}" needs a description (when to use it)` }
    if (!body) return { ok: false, error: `Skill "${sName}" is empty` }
    if (body.length > ROLE_LIMITS.skillBody) {
      return { ok: false, error: `Skill "${sName}" is ${body.length} characters; keep it under ${ROLE_LIMITS.skillBody}` }
    }
    seen.add(sName)
    skills.push({ name: sName, description, body })
  }
  const source = parseSource(v.source)
  return {
    ok: true,
    value: {
      name,
      kind,
      ...(lane ? { lane } : {}),
      summary: oneLine(str(v.summary), ROLE_LIMITS.summary),
      prompt,
      skills,
      ...(source ? { source } : {})
    }
  }
}

function parseSource(value: unknown): RoleSource | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const v = value as Record<string, unknown>
  const turns = (typeof v.turns === 'object' && v.turns !== null ? v.turns : {}) as Record<string, unknown>
  if (typeof v.agent !== 'string' || typeof v.distilledAt !== 'number') return undefined
  return {
    agent: oneLine(v.agent, ROLE_LIMITS.name),
    preset: typeof v.preset === 'string' ? v.preset : '',
    turns: { from: Number(turns.from) || 0, to: Number(turns.to) || 0 },
    distilledAt: v.distilledAt
  }
}

/** A YAML scalar that survives any text: a JSON string is valid YAML. */
const yamlString = (text: string): string => JSON.stringify(text)

/** The SKILL.md file: frontmatter (name, description) and the body. */
export function renderSkillMd(skill: RoleSkill): string {
  return ['---', `name: ${skill.name}`, `description: ${yamlString(skill.description)}`, '---', '', skill.body.trim(), ''].join('\n')
}

/** The body of a SKILL.md, without its frontmatter. */
export function skillMdBody(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text)
  return (m ? text.slice(m[0].length) : text).trim()
}

const KIND_LINE: Record<RoleKind, string> = {
  coordinator: 'You are a coordinator: you follow the crew\'s finished work in your lane and never take the owner\'s tasks yourself.',
  orchestrator: 'You are an orchestrator: split the work, hand pieces to teammates (or recruit one), and write the summary when every piece is done.',
  executor: 'You are an executor: you do the work yourself.'
}

/** The file in a session copy that holds the whole role (role-session.ts). */
export const ROLE_FILE_NAME = 'ROLE.md'

export interface RoleMessageSkill {
  name: string
  description: string
  /** Absolute SKILL.md path, for a harness that reads files. */
  path?: string
  /** The body, inlined for a harness that cannot read files. */
  body?: string
}

/**
 * What the agent is told when it takes a role on in a running session: the
 * prompt, then each skill's name and when to use it, with where to read it
 * (or the body itself where the harness cannot read files). Progressive
 * disclosure, as the harnesses' own skill loaders do it: the bodies are read
 * when they apply, not pasted into every turn.
 */
export function roleMessage(
  role: { name: string; kind: RoleKind; lane?: RoleLane; prompt: string },
  skills: readonly RoleMessageSkill[],
  opts: { again?: boolean; replaces?: string } = {}
): string {
  const head = opts.again
    ? `[Cookrew role: ${role.name}] Your context was compacted, so here is your role again. Keep working as before.`
    : `[Cookrew role: ${role.name}] For the rest of this session, take on this role.${replacing(opts.replaces)}`
  const kindLine = `${KIND_LINE[role.kind]}${role.kind === 'coordinator' && role.lane ? ` Your lane: ${role.lane}.` : ''}`
  const lines = [head, '', kindLine, '', role.prompt.trim()]
  if (skills.length > 0) {
    lines.push('', '## Skills that come with this role')
    for (const s of skills) {
      if (s.body !== undefined) {
        lines.push('', `### ${s.name}`, `Use when: ${s.description}`, '', s.body.trim())
      } else {
        lines.push(`- ${s.name}: ${s.description}${s.path ? ` Read ${s.path} when this applies, and follow it.` : ''}`)
      }
    }
  }
  lines.push('', 'Reply with one line saying you have taken the role on, then wait for the next task.')
  return lines.join('\n')
}

const replacing = (was: string | undefined): string =>
  was ? ` It replaces the role "${was}" you were given before in this session: drop that one and its skills.` : ''

/**
 * The message for an agent that reads files: a pointer to the role in its
 * session copy, never the role's text. The text stays in that one folder
 * (and the agent's own transcript once it reads it), so it is not copied into
 * dispatch records, the turn ledger, a launch line or a process list.
 */
export function rolePointerMessage(
  role: { name: string },
  roleFile: string,
  opts: { again?: boolean; replaces?: string } = {}
): string {
  if (opts.again) {
    return `[Cookrew role: ${role.name}] Your context was compacted. Read ${roleFile} again now and keep following it, as before.`
  }
  return [
    `[Cookrew role: ${role.name}] For the rest of this session, take on the role in ${roleFile}: read that file now and follow it. It names this role's skills and where to read each one.${replacing(opts.replaces)}`,
    'Reply with one line saying you have taken the role on, then wait for the next task.'
  ].join('\n')
}

/**
 * The system prompt a NEW agent starts with when it is recruited with a role
 * (Claude --append-system-prompt, Codex developer_instructions). Its skills
 * are loaded natively where the harness can (Claude --plugin-dir), so only
 * the index is named here when `skills` is given.
 */
export function roleSystemPrompt(
  role: { name: string; kind: RoleKind; lane?: RoleLane; prompt: string },
  skills: readonly RoleMessageSkill[] = []
): string {
  const kindLine = `${KIND_LINE[role.kind]}${role.kind === 'coordinator' && role.lane ? ` Your lane: ${role.lane}.` : ''}`
  const lines = [`## Your role: ${role.name}`, kindLine, '', role.prompt.trim()]
  if (skills.length > 0) {
    lines.push('', '## Skills that come with this role')
    for (const s of skills) {
      lines.push(`- ${s.name}: ${s.description}${s.path ? ` Read ${s.path} when this applies, and follow it.` : ''}`)
    }
  }
  return lines.join('\n')
}
