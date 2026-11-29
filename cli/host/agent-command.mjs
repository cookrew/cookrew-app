// HOW THE ACP HOST STARTS AN AGENT'S COMMAND ON THIS OS.
//
// Everywhere but Windows the word is the program, and spawn finds it on PATH.
// On Windows npm installs an agent (`npm i -g @deepseek-ai/dsh`) as dsh.cmd,
// next to an extension-less sh script for Git Bash: spawn finds only a .exe or
// .com by a bare word, and Node starts a .cmd only through cmd.exe. So there
// the word is looked up on PATH by PATHEXT, a program is started straight, and
// a script is handed to cmd.exe with every argument quoted for it (the rules
// cross-spawn uses, which the host cannot import: it runs on node's modules only).

import { statSync } from 'node:fs'
import path from 'node:path'

/** cmd.exe's own characters: each is escaped with a caret. */
const CMD_META = /([()\][%!^"`<>&|;, *?])/g
/** An argument that cmd.exe and the program both read the same way bare. */
const PLAIN = /^[\w\-.:\\/@+~]+$/
/**
 * What no quoting carries through a .cmd safely: npm's shim reads `%*` through
 * cmd.exe a second time, so a quote can end the quoting there (BatBadBut,
 * CVE-2024-27980), and a line break ends the command.
 */
const CMD_UNSAFE = /["\r\n\0]/
/** An npm shim in a package's node_modules\.bin reads its arguments through cmd.exe once more. */
const BIN_SHIM = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i

const isFile = (file) => {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

/** A variable by its name in any case, the way a Windows child reads its env: the first name in sort order wins. */
function envValue(env, name) {
  const key = Object.keys(env).sort().find((one) => one.toUpperCase() === name)
  return key === undefined ? undefined : env[key]
}

/** One argument on a command line that cmd.exe reads, then the program (MSVCRT rules). */
export function cmdArgument(arg, twice = false) {
  const text = String(arg)
  if (PLAIN.test(text)) return text
  // Backslashes before a quote, and at the end (before the closing quote), are doubled.
  const quoted = `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`
  const once = quoted.replace(CMD_META, '^$1')
  return twice ? once.replace(CMD_META, '^$1') : once
}

/** Where Windows finds a command word: the path as named, else the first PATH dir holding it under a PATHEXT. */
export function windowsWhich(word, env, exists = isFile) {
  const extensions = (envValue(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((ext) => ext !== '')
  // A word without an extension is never run as itself: npm's file of that name is an sh script.
  const names = path.win32.extname(word) !== '' ? [word] : extensions.map((ext) => `${word}${ext.toLowerCase()}`)
  const dirs = /[\\/]/.test(word) ? [''] : (envValue(env, 'PATH') ?? '').split(';').filter((dir) => dir !== '')
  for (const dir of dirs) {
    for (const name of names) {
      const file = dir === '' ? name : path.win32.join(dir, name)
      if (exists(file)) return file
    }
  }
  return null
}

/**
 * What to hand spawn for `bin args`: { file, args, options } (options are added to the host's own).
 * Throws (code EINVAL) for an argument a .cmd cannot be given safely.
 */
export function agentCommand(bin, args, { env = process.env, platform = process.platform, exists = isFile } = {}) {
  if (platform !== 'win32') return { file: bin, args, options: {} }
  const found = windowsWhich(bin, env, exists)
  // Not found: the word as named, so spawn says ENOENT and the host says how to install it.
  if (found === null) return { file: bin, args, options: {} }
  if (!/\.(cmd|bat)$/i.test(found)) return { file: found, args, options: {} }
  const unsafe = args.find((arg) => CMD_UNSAFE.test(String(arg)))
  if (unsafe !== undefined) {
    throw Object.assign(new Error(`an argument with a quote or a line break cannot be passed to ${path.win32.basename(found)} safely`), { code: 'EINVAL' })
  }
  const twice = BIN_SHIM.test(found)
  const line = [path.win32.normalize(found).replace(CMD_META, '^$1'), ...args.map((arg) => cmdArgument(arg, twice))].join(' ')
  return {
    // Never a bare cmd.exe: Windows would look for it in the agent's workspace first.
    file: envValue(env, 'COMSPEC') ?? path.win32.join(envValue(env, 'SYSTEMROOT') ?? 'C:\\Windows', 'System32', 'cmd.exe'),
    args: ['/d', '/s', '/c', `"${line}"`],
    options: { windowsVerbatimArguments: true }
  }
}
