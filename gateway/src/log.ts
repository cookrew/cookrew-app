/**
 * THE GATEWAY'S LOG: one JSON line per event, and only these fields. Who
 * (username), which model, what status, how long, how many credits, which
 * refusal. Never a token, a pass, a key, a header or a byte of what anyone
 * asked or was answered: the fields are named here and nothing else is
 * written, and every string is redacted on the way out as a second guard.
 */

export interface LogFields {
  readonly ev: string
  readonly user?: string
  readonly model?: string
  readonly status?: number
  readonly ms?: number
  readonly credits?: number
  readonly code?: string
  readonly count?: number
  /** A sentence of the gateway's own, never an upstream's text. */
  readonly note?: string
}

export type Log = (fields: LogFields) => void

const FIELDS: readonly (keyof LogFields)[] = ['ev', 'user', 'model', 'status', 'ms', 'credits', 'code', 'count', 'note']

const SECRET_SHAPES: readonly RegExp[] = [
  // An upstream key (sk-…) or access token (ot_…).
  /\b(?:sk|ot)[-_][A-Za-z0-9_-]{6,}/g,
  // A registry pass: two long base64url halves around a dot. Tried from where a run of such letters begins
  // and nowhere inside it: the same matches, and a long run with no dot is looked through once, not once a letter.
  /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g
]

export const redact = (text: string): string => SECRET_SHAPES.reduce((out, shape) => out.replace(shape, '[redacted]'), text)

const clean = (value: unknown): unknown => (typeof value === 'string' ? redact(value).slice(0, 300) : value)

export function makeLog(write: (line: string) => void, now: () => number = Date.now): Log {
  return (fields) => {
    const picked = Object.fromEntries(
      FIELDS.flatMap((name) => {
        const value = (fields as unknown as Record<string, unknown>)[name]
        return value === undefined || (typeof value !== 'string' && typeof value !== 'number') ? [] : [[name, clean(value)]]
      })
    )
    write(JSON.stringify({ t: new Date(now()).toISOString(), ...picked }))
  }
}

/** A log that writes nowhere: for a part used without one. */
export const silentLog: Log = () => undefined
