import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/**
 * IS THIS HOST SANDBOX-CAPABLE: it runs E2B Embed, and its credentials are in
 * ~/.e2b-embed/env.sh (0600), as `export E2B_API_KEY=...` lines. The file is
 * read here and nowhere else; what it holds is handed to the SDK as arguments,
 * never put in process.env, and never logged or answered to anyone.
 */

export interface E2bConnection {
  readonly apiKey: string
  readonly apiUrl?: string
  readonly sandboxUrl?: string
}

/** Tests (and an unusual install) point elsewhere. */
export const E2B_ENV_FILE_VAR = 'COOKREW_E2B_ENV_FILE'

export function e2bEnvFile(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const named = env[E2B_ENV_FILE_VAR]
  return typeof named === 'string' && named.trim() !== '' ? named : path.join(home, '.e2b-embed', 'env.sh')
}

const unquote = (value: string): string => {
  const trimmed = value.trim()
  const quoted = trimmed.length >= 2 && (trimmed[0] === '"' || trimmed[0] === "'") && trimmed[trimmed.length - 1] === trimmed[0]
  return quoted ? trimmed.slice(1, -1) : trimmed
}

/** `export KEY=value` (or `KEY=value`) lines; comments and anything else are skipped. */
export function parseEnvLines(text: string): Record<string, string> {
  const pairs = text.split('\n').flatMap((raw): [string, string][] => {
    const found = raw.trim().match(/^(?:export\s+)?([A-Z][A-Z0-9_]*)=(.*)$/)
    return found ? [[found[1], unquote(found[2])]] : []
  })
  return Object.fromEntries(pairs)
}

const urlOr = (value: string | undefined): string | undefined => {
  if (!value) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? value : undefined
  } catch {
    return undefined
  }
}

/** The connection, or null when the file is missing or holds no key: then this host makes no sandboxes. */
export function readE2bConnection(file: string = e2bEnvFile()): E2bConnection | null {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const vars = parseEnvLines(text)
  const apiKey = vars.E2B_API_KEY
  if (!apiKey) return null
  const apiUrl = urlOr(vars.E2B_API_URL)
  const sandboxUrl = urlOr(vars.E2B_SANDBOX_URL)
  return { apiKey, ...(apiUrl ? { apiUrl } : {}), ...(sandboxUrl ? { sandboxUrl } : {}) }
}
