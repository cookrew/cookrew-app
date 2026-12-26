/** The modules a turn record is made by, relative to the repository. */
export const TURN_PARSERS: readonly string[]
/** The modules an agent's dials are read by (src/main/kept-dials.ts), relative to the repository. */
export const DIAL_READERS: readonly string[]
/** The digest of those modules' code, with everything they import: forty hex digits. */
export function turnParsersDigest(root: string, entries?: readonly string[]): Promise<string>
