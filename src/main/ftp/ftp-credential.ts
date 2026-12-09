import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * THE FTP DOOR'S ACCOUNT (ftp-server.ts): one user, `cookrew`, and a password
 * this machine made — 24 random bytes, base64url — kept in `<home>/ftp.json`,
 * readable by this account alone. It is never sent anywhere by the app: the
 * owner reads it with `cookrew ftp` on the machine, and a paired machine is
 * handed it over the sealed line when it asks to send or fetch a file.
 * `renew` makes a new one; the old stops working at once.
 */

export const FTP_USER = 'cookrew'

export interface FtpCredential {
  readonly user: string
  readonly password: string
}

const fileOf = (home: string): string => path.join(home, 'ftp.json')

function fresh(): FtpCredential {
  return { user: FTP_USER, password: randomBytes(24).toString('base64url') }
}

function write(home: string, credential: FtpCredential): void {
  mkdirSync(home, { recursive: true })
  const file = fileOf(home)
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(credential), { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
}

/** This machine's FTP account, made on first ask. */
export function ftpCredential(home: string): FtpCredential {
  try {
    const raw = JSON.parse(readFileSync(fileOf(home), 'utf8')) as Partial<FtpCredential>
    if (raw.user === FTP_USER && typeof raw.password === 'string' && raw.password.length >= 24) {
      return { user: raw.user, password: raw.password }
    }
  } catch {
    // None yet, or unreadable: a new one below.
  }
  const made = fresh()
  write(home, made)
  return made
}

/** A new password; the old one stops working at once. */
export function renewFtpCredential(home: string): FtpCredential {
  const made = fresh()
  write(home, made)
  return made
}
