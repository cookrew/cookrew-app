import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * TURN's SHARED SECRET: coturn's static-auth-secret, and the key /v1/turn
 * signs credentials with. It is made here, once, on the first start that
 * finds none — 32 random bytes as hex, in a file only this user can read —
 * and never leaves the box: not in a response, not in an argument, not in a
 * log line.
 *
 * A file anyone else may read is refused rather than used, the way ssh treats
 * a private key: a secret that has been readable cannot be known to be one.
 */

export interface Secret {
  readonly secret: string
  /** Made by this call (and so new to coturn and to every credential). */
  readonly created: boolean
}

const WORD = /^[A-Za-z0-9+/=_-]+$/
const MIN_LENGTH = 32
const MAX_LENGTH = 256

const checked = (file: string, text: string): string => {
  const secret = text.trim()
  if (secret.length < MIN_LENGTH || secret.length > MAX_LENGTH) {
    throw new Error(`turn.secretFile: ${file} must hold at least ${MIN_LENGTH} and at most ${MAX_LENGTH} characters`)
  }
  if (!WORD.test(secret)) throw new Error(`turn.secretFile: ${file} must hold one word of letters, digits or + / = _ -`)
  return secret
}

const ownerOnly = (file: string): void => {
  if (process.platform === 'win32') return
  const mode = statSync(file).mode & 0o777
  if ((mode & 0o077) !== 0) {
    throw new Error(`turn.secretFile: ${file} may be read by others (mode ${mode.toString(8)}); chmod 600 it, or delete it to have a new one made`)
  }
}

const read = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error(`turn.secretFile: ${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`)
  }
}

/** The secret in `file`, made 0600 when there is none. Throws, with the file named, on one it will not use. */
export function ensureSecret(file: string): Secret {
  const existing = read(file)
  if (existing !== null) {
    ownerOnly(file)
    return { secret: checked(file, existing), created: false }
  }
  const secret = randomBytes(32).toString('hex')
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    // 'wx': never over a file made between the read above and here.
    writeFileSync(file, `${secret}\n`, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return ensureSecret(file)
    throw new Error(`turn.secretFile: ${file} cannot be made (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`)
  }
  return { secret, created: true }
}
