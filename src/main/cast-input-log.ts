import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'

/**
 * THE CAST INPUT LOG (owner 12-10, for diagnosing "taps in the card do nothing").
 *
 * One line per cast input request and its fate — accepted, or dropped with the
 * reason (no control grant, viewport/revision mismatch, …), plus every Take/Stop
 * control request and its answer. Written to <cookrewHome>/logs/cast-input.log so
 * the Mac side of a failure is greppable after a retry.
 *
 * Never a cookie value, a token or a secret: the card id, the viewer identity
 * (its key and name, which the pairing already proved) and short reasons only.
 */

const MAX_BYTES = 2 * 1024 * 1024

export function castInputLogPath(): string {
  return path.join(cookrewHome(), 'logs', 'cast-input.log')
}

/** Append one line; swallows every error (logging must never break input). */
export function logCastInput(line: string): void {
  try {
    const file = castInputLogPath()
    mkdirSync(path.dirname(file), { recursive: true })
    try {
      if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`)
    } catch {
      // no file yet
    }
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 })
  } catch {
    // never throw from logging
  }
}
