/** True where a Chrome started with `env` would find no login keychain (chrome-keychain.mjs). */
export function keychainOutOfReach(
  env?: NodeJS.ProcessEnv | Readonly<Record<string, string | undefined>>,
  accountHome?: () => string,
  platform?: NodeJS.Platform,
  realpath?: (dir: string) => string
): boolean

/** The flags a Chrome started with `env` needs for it: --use-mock-keychain, or none. */
export function keychainArgs(env?: NodeJS.ProcessEnv | Readonly<Record<string, string | undefined>>): string[]
