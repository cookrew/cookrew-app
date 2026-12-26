/**
 * THE UPDATE CHECK'S WORDS AND RULES.
 *
 * Main looks (main/update-check.ts) and says what it found; its row opens the
 * release page. A native shell that can install releases downloads the found one
 * and offers a restart over it (native/app/update_install.go).
 */

export const RELEASES_API = 'https://api.github.com/repos/cookrew/cookrew-app/releases/latest'
const RELEASE_PAGES = 'https://github.com/cookrew/cookrew-app/releases/'
/** The page that sends a browser on to the newest published release: no draft, no prerelease. */
export const LATEST_PAGE = `${RELEASE_PAGES}latest`

export interface UpdateRelease {
  readonly version: string
  readonly url: string
}

export interface UpdateStatus {
  readonly on: boolean
  /** Main installs nothing: the native shell fills these two in for the row it draws. */
  readonly auto: false
  readonly install: 'page'
  /** A release newer than this build, while the check is on. */
  readonly available: UpdateRelease | null
}

const parts = (version: string): readonly number[] | null => (/^\d+\.\d+\.\d+$/.test(version) ? version.split('.').map(Number) : null)

export function isNewer(candidate: string, current: string): boolean {
  const next = parts(candidate)
  const now = parts(current)
  if (next === null || now === null) return false
  const differs = next.findIndex((part, i) => part !== now[i])
  return differs >= 0 && next[differs] > now[differs]
}

/** A saved or bridged release: stored words are read, never trusted as shaped. */
export function parseUpdateRelease(raw: unknown): UpdateRelease | null {
  const r = raw as Partial<UpdateRelease> | null
  if (typeof r?.version !== 'string' || typeof r.url !== 'string') return null
  // Only this repo's pages: the answer never picks where the browser goes.
  return parts(r.version) !== null && r.url.startsWith(RELEASE_PAGES) ? { version: r.version, url: r.url } : null
}

/** Where the latest page sent us, as a release, or null: only `…/releases/tag/v1.2.3` of this repo. */
export function readLatestPage(location: string | null): UpdateRelease | null {
  const tag = location?.startsWith(`${RELEASE_PAGES}tag/v`) ? location.slice(`${RELEASE_PAGES}tag/v`.length) : null
  return tag === null ? null : parseUpdateRelease({ version: tag, url: location })
}

/** A GitHub answer as a release, or null. */
export function readRelease(raw: unknown): UpdateRelease | null {
  const r = raw as { tag_name?: unknown; html_url?: unknown; draft?: unknown; prerelease?: unknown } | null
  if (typeof r?.tag_name !== 'string' || r.draft === true || r.prerelease === true) return null
  return parseUpdateRelease({ version: r.tag_name.replace(/^v/, ''), url: r.html_url })
}

