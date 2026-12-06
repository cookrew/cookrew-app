import { existsSync } from 'node:fs'
import { userInfo } from 'node:os'

/**
 * The shell a terminal runs: SHELL when it names one that exists, else the account's
 * login shell (what preflight.ts reads), else /bin/zsh (the Mac's), /bin/bash, /bin/sh.
 *
 * Not `process.env.SHELL ?? '/bin/zsh'`: an app started by the desktop has no SHELL,
 * and on Linux there is no /bin/zsh, so every shell card of the Linux MyGo build died
 * with "execvp(3) failed: No such file or directory" (12-07).
 */
export function loginShell(
  env: NodeJS.ProcessEnv = process.env,
  account: string | null = accountShell(),
  exists: (file: string) => boolean = existsSync
): string {
  const named = [env.SHELL, account].filter((s): s is string => typeof s === 'string' && s.startsWith('/'))
  for (const shell of [...named, '/bin/zsh', '/bin/bash', '/bin/sh']) if (exists(shell)) return shell
  return '/bin/sh'
}

function accountShell(): string | null {
  try {
    return userInfo().shell ?? null
  } catch {
    return null
  }
}
