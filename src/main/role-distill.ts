// MAKE A ROLE FROM WHAT AN AGENT DID (owner 2026-12-06): distill its own record
// (the turn ledger: each prompt and reply, not checkpoints, not a session copy)
// into a reusable prompt plus skills, the way /compact or make-skill do.
//
//   turns ─► digest (newest first, under a budget, then in order)
//         ─► scrubbed (sealed values, credential shapes, workdir → {{dir0}}, home → {{home}})
//         ─► one headless completion with NO tools (claude --print; codex exec when only Codex is here)
//         ─► JSON ─► parseRoleDraft ─► masked again ─► scanned
//         ─► a DRAFT and its findings. Nothing is written: the person reviews it first.
//
// The model never sees a secret the scrubber knows, and whatever it writes
// back is scanned again before a save can accept it (roles.ts).

import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { maskHome } from './preset-scrub'
import { draftFindings, maskDraft } from './roles'
import { parseRoleDraft, ROLE_KINDS, ROLE_LIMITS, type RoleDistillResult } from '../shared/role'
import type { TurnRecord } from '../shared/turn'

/** The digest's size: enough for a long session's gist, small enough for one fast call. */
export const DIGEST_BUDGET = 24_000
const PROMPT_CAP = 2_000
const REPLY_CAP = 3_000
/** A distill is a person waiting on a sheet: long enough for a big model, never forever. */
export const DISTILL_TIMEOUT_MS = 180_000

export interface DigestInput {
  turns: readonly TurnRecord[]
  /** The card's folder, written as {{dir0}}. */
  cwd: string
  scrub: (text: string) => string
  budget?: number
}

export interface Digest {
  text: string
  from: number
  to: number
  count: number
}

function cap(text: string, max: number): string {
  const t = text.trim()
  return t.length <= max ? t : `${t.slice(0, max)} […]`
}

/** One turn's text with the card's paths and every known secret taken out. */
function clean(text: string, cwd: string, scrub: (text: string) => string): string {
  const dirMasked = cwd.length > 1 ? text.split(cwd).join('{{dir0}}') : text
  return maskHome(scrub(dirMasked))
}

/**
 * The newest turns that fit the budget, written oldest first: a role is
 * about how the agent ended up working, so the recent turns win when the
 * record is long.
 */
export function buildDigest({ turns, cwd, scrub, budget = DIGEST_BUDGET }: DigestInput): Digest | null {
  const usable = turns.filter((t) => t.prompt.trim().length > 0 || t.reply.trim().length > 0)
  const picked: string[] = []
  let used = 0
  let from = 0
  let to = 0
  for (let i = usable.length - 1; i >= 0; i -= 1) {
    const t = usable[i]
    // Scrubbed WHOLE, then cut: a cut through a credential leaves a prefix no shape matches.
    const block = [`### Turn ${t.index}`, `USER: ${cap(clean(t.prompt, cwd, scrub), PROMPT_CAP)}`, `AGENT: ${cap(clean(t.reply, cwd, scrub), REPLY_CAP)}`].join('\n')
    if (used + block.length > budget && picked.length > 0) break
    picked.unshift(block)
    used += block.length
    from = t.index
    if (to === 0) to = t.index
  }
  if (picked.length === 0) return null
  return { text: picked.join('\n\n'), from, to, count: picked.length }
}

/** What the model is asked. English: it is the product's own instruction. */
export function distillInstruction(agent: string, digest: Digest): string {
  return [
    'You turn the record of an AI coding agent\'s session into a reusable ROLE for future agents.',
    'A role is a system-prompt-style brief plus a few skills (Agent Skills: a SKILL.md with a name, a description of when to use it, and a body of steps).',
    '',
    'Rules:',
    '- Distill HOW this agent works and what it is responsible for, not the one task it did. Write it so a fresh agent can take the role on another day, in another task.',
    '- Generalise: no secrets, tokens, passwords, host names, account names, email addresses, ticket numbers or personal names. Keep placeholders such as {{dir0}} and {{home}} as they are.',
    '- prompt: second person ("You are…"), at most 400 words: responsibilities, how to work, what to check before saying done, how to report.',
    '- skills: 1 to 4 repeatable procedures this session shows (a release check, a QA pass, a review routine…). Each name kebab-case; description one sentence starting with "Use when"; body numbered steps with the exact commands that recur (placeholders for anything specific). No skill for something done once.',
    `- kind: one of ${ROLE_KINDS.join(', ')}. coordinator = follows others' finished work in a lane (lane: "test" or "release") and never takes the owner's tasks; orchestrator = splits work and hands it out, then summarises; executor = does the work.`,
    `- name: a short role title (at most ${ROLE_LIMITS.name} characters), in the language the user wrote in. summary: one line.`,
    '',
    'Answer with ONE JSON object and nothing else:',
    '{"name": "...", "kind": "executor", "lane": null, "summary": "...", "prompt": "...", "skills": [{"name": "...", "description": "Use when ...", "body": "1. ..."}]}',
    '',
    `The session of the agent "${agent}" (${digest.count} turns, T${digest.from}–T${digest.to}):`,
    '',
    digest.text
  ].join('\n')
}

/** The first balanced JSON object in a model's answer (fences and prose around it are dropped). */
export function extractJsonObject(text: string): unknown {
  const start = text.indexOf('{')
  if (start < 0) throw new Error('The answer holds no JSON object')
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
    } else if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return JSON.parse(text.slice(start, i + 1))
    }
  }
  throw new Error('The answer\'s JSON is cut off')
}

/** A headless one-shot completion: prompt in, text out. */
export type Complete = (prompt: string) => Promise<string>

export interface DistillInput {
  agent: string
  preset: string
  turns: readonly TurnRecord[]
  cwd: string
  scrub: (text: string) => string
  complete: Complete
  now?: () => number
}

export async function distillRole(input: DistillInput): Promise<RoleDistillResult> {
  const digest = buildDigest({ turns: input.turns, cwd: input.cwd, scrub: input.scrub })
  if (!digest) throw new Error(`${input.agent} has no finished turns to make a role from yet.`)
  const agent = maskHome(input.scrub(input.agent))
  const answer = await input.complete(distillInstruction(agent, digest))
  let raw: unknown
  try {
    raw = extractJsonObject(answer)
  } catch (error) {
    throw new Error(`The distiller's answer was not a role: ${(error as Error).message}`)
  }
  const parsed = parseRoleDraft({
    ...(raw as Record<string, unknown>),
    source: { agent, preset: input.preset, turns: { from: digest.from, to: digest.to }, distilledAt: (input.now ?? Date.now)() }
  })
  if (!parsed.ok) throw new Error(`The distiller's answer was not a usable role: ${parsed.error}`)
  // Masked and scrubbed once more: what the model wrote is not trusted either.
  const draft = maskDraft(parsed.value)
  const scrubbed = {
    ...draft,
    prompt: input.scrub(draft.prompt),
    summary: input.scrub(draft.summary),
    skills: draft.skills.map((s) => ({ ...s, description: input.scrub(s.description), body: input.scrub(s.body) }))
  }
  return { draft: scrubbed, findings: draftFindings(scrubbed) }
}

export interface Distiller {
  file: string
  args: string[]
  /** How to read the text out of what it prints. */
  read: (stdout: string) => string
}

/** Claude's --output-format json wraps the answer: {"result": "..."}. */
function claudeResult(stdout: string): string {
  const parsed = JSON.parse(stdout) as { result?: unknown; is_error?: unknown }
  if (parsed.is_error === true) throw new Error(typeof parsed.result === 'string' ? parsed.result : 'claude reported an error')
  if (typeof parsed.result !== 'string') throw new Error('claude printed no result')
  return parsed.result
}

/**
 * Which harness distills, prompt on stdin. Claude when it is installed (no
 * tools, no MCP, no session written, the user's settings only); Codex's exec
 * (read-only, ephemeral) otherwise. Absent: neither is here.
 */
export function distillerFor(installed: (bin: string) => boolean, model = process.env.COOKREW_ROLE_DISTILL_MODEL): Distiller | null {
  if (installed('claude')) {
    return {
      file: 'claude',
      args: [
        '--print',
        '--output-format',
        'json',
        '--max-turns',
        '1',
        '--tools',
        '',
        '--strict-mcp-config',
        '--no-session-persistence',
        '--setting-sources',
        'user',
        ...(model ? ['--model', model] : [])
      ],
      read: claudeResult
    }
  }
  if (installed('codex')) {
    return {
      file: 'codex',
      args: ['exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', ...(model ? ['--model', model] : []), '-'],
      read: (stdout) => stdout
    }
  }
  return null
}

/** Run a distiller as a child process with the prompt on stdin, in an empty folder. */
export function runDistiller(d: Distiller, env: NodeJS.ProcessEnv, timeoutMs = DISTILL_TIMEOUT_MS): Complete {
  return (prompt) =>
    new Promise((resolve, reject) => {
      const child = spawn(d.file, d.args, { cwd: tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'] })
      let out = ''
      let err = ''
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        reject(new Error(`The distiller took longer than ${Math.round(timeoutMs / 1000)} s and was stopped.`))
      }, timeoutMs)
      child.stdout.on('data', (b: Buffer) => (out += b.toString('utf8')))
      child.stderr.on('data', (b: Buffer) => (err += b.toString('utf8')))
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(new Error(`Could not start ${d.file}: ${error.message}`))
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code !== 0) {
          reject(new Error(`${d.file} exited ${code}: ${err.trim().split('\n').slice(-2).join(' ').slice(0, 300) || 'no message'}`))
          return
        }
        try {
          resolve(d.read(out))
        } catch (error) {
          reject(error as Error)
        }
      })
      child.stdin.end(prompt)
    })
}
