// NO KEYCHAIN WHERE THERE IS NONE — the one judgment every Chrome (or other
// Chromium: Electron, chrome-headless-shell) this repository starts goes through.
//
// Chrome keeps its cookie key in the login keychain ("Chrome Safe Storage").
// Started with a HOME that is not the account's own — an isolated daemon (the
// e2e tests, a -sandbox QA copy), a test or script that gives its Chrome a HOME
// of its own — it finds no keychain there, and macOS asks to make one: a
// "Keychain Not Found" dialog (Cancel / Reset To Defaults) on the desk of
// whoever is logged in (authd: right system.keychain.create.loginkc). There the
// Chrome gets --use-mock-keychain; the account's own HOME keeps the real
// keychain. 2026-12-03: 24 dialogs from the e2e runs (P2, 2eff1b71), then one
// more from a test that started its own Chrome outside HeadlessInstance.
//
// Plain JavaScript so the scripts that start Chrome (scripts/*.mjs) reach the
// same code as main (headless-chrome.ts · keychainOutOfReach). Any new place
// that starts a Chrome must ask here: tests/chrome-keychain-guard.test.ts fails
// a file that starts one without.

import { realpathSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'

/**
 * True where a Chrome started with `env` would find no login keychain: macOS,
 * and a HOME that is not the account's own (compared after symlinks).
 */
export function keychainOutOfReach(
  env = process.env,
  accountHome = () => userInfo().homedir,
  platform = process.platform,
  realpath = realpathSync
) {
  if (platform !== 'darwin' || !env.HOME) return false
  const real = (dir) => {
    try {
      return realpath(dir)
    } catch {
      return path.resolve(dir)
    }
  }
  try {
    return real(env.HOME) !== real(accountHome())
  } catch {
    return false
  }
}

/** The flags a Chrome started with `env` needs for it: --use-mock-keychain, or none. */
export function keychainArgs(env = process.env) {
  return keychainOutOfReach(env) ? ['--use-mock-keychain'] : []
}
