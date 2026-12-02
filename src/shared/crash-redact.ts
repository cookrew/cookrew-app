/**
 * WHAT A CRASH REPORT MAY NOT CARRY, taken out before it is written to disk.
 *
 * Two copies of these rules exist — this one (the daemon, and the Electron app
 * that shares it) and native/core/crash/redact.go (the MyGo app) — and both are
 * held to ONE list of cases, tests/fixtures/crash-redact-cases.json, so they
 * cannot drift apart: change a rule here and the Go test fails until it
 * changes there too.
 *
 * In order: a web address's query (where tokens live), email addresses,
 * bearer credentials, `key=value` secrets, the shapes of known tokens, then the
 * person's home folder (→ ~) and any other account's (→ /Users/[user]).
 */

export interface RedactRule {
  readonly pattern: RegExp
  readonly replace: string
}

export const REDACT_RULES: readonly RedactRule[] = [
  { pattern: /\b((?:https?|wss?):\/\/[^\s?#"'<>]+)\?[^\s#"'<>]*/gi, replace: '$1?[query]' },
  { pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, replace: '[email]' },
  // Before key=value: `Authorization: Bearer x` must lose x, not just the word Bearer.
  { pattern: /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, replace: '$1 [token]' },
  {
    pattern: /\b(password|passwd|passcode|secret|token|api[_-]?key|access[_-]?key|authorization|cookie)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi,
    replace: '$1$2[redacted]'
  },
  { pattern: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, replace: '[token]' },
  { pattern: /\bot_[A-Za-z0-9_-]{12,}/g, replace: '[token]' },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, replace: '[token]' },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, replace: '[token]' },
  { pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, replace: '[token]' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, replace: '[token]' },
  { pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, replace: '[token]' }
]

const OTHER_HOMES: readonly RedactRule[] = [
  { pattern: /\/Users\/[^/\s"'<>:]+/g, replace: '/Users/[user]' },
  { pattern: /\/home\/[^/\s"'<>:]+/g, replace: '/home/[user]' },
  { pattern: /([A-Za-z]:\\\\?Users\\\\?)[^\\\s"'<>:]+/g, replace: '$1[user]' }
]

/** One string, with this machine's home folder `home` (may be empty). */
export function redact(text: string, home: string): string {
  let out = text
  for (const rule of REDACT_RULES) out = out.replace(rule.pattern, rule.replace)
  if (home.length > 1) out = out.split(home).join('~')
  for (const rule of OTHER_HOMES) out = out.replace(rule.pattern, rule.replace)
  return out
}

/** Every string anywhere in a JSON value — keys included — redacted; the shape kept. */
export function redactDeep<T>(value: T, home: string): T {
  if (typeof value === 'string') return redact(value, home) as T
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, home)) as T
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [redact(key, home), redactDeep(item, home)])) as T
  }
  return value
}
