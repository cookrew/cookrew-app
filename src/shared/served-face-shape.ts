/**
 * THE FACE'S BOUNDS — shared by the serve sheet (renderer) and the IPC that
 * judges it (main, served-face.ts), so the sheet can refuse what main would
 * refuse while the button is still unpressed. The registry holds the same
 * numbers (registry/src/doors.ts).
 */
export const SUMMARY_MAX = 160
export const TAGS_MAX = 5
export const HARNESSES_MAX = 8

/** A tag: a slug, 1–24 characters. */
export const TAG = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/
/** No control characters anywhere in a summary. */
export const PLAIN = /^[^\p{Cc}]*$/u

