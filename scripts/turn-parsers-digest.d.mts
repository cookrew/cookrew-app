/** The modules a turn record is made by, relative to the repository. */
export const TURN_PARSERS: readonly string[]
/** The digest of those modules' code, with everything they import: forty hex digits. */
export function turnParsersDigest(root: string, entries?: readonly string[]): Promise<string>
