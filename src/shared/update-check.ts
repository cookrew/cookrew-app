export const RELEASES_API = 'https://api.github.com/repos/cookrew/cookrew-app/releases/latest'
export const PREVIEW_RELEASES_API = 'https://api.github.com/repos/cookrew/cookrew-app/releases?per_page=100'
const RELEASE_PAGES = 'https://github.com/cookrew/cookrew-app/releases/'

const WHAT_GITHUB_SEES = 'GitHub sees your IP address, and nothing about your work is sent.'
export const UPDATE_ROW_NOTE = `Every 6 hours, asks GitHub for the latest version. ${WHAT_GITHUB_SEES}`
export const UPDATE_AUTO_NOTE = `Every 6 hours, asks GitHub for the latest version and downloads it. ${WHAT_GITHUB_SEES}`

export type UpdateChannel = 'stable' | 'preview'
export const isUpdateChannel = (value: unknown): value is UpdateChannel => value === 'stable' || value === 'preview'
export const updateChannelOf = (value: unknown): UpdateChannel => value === 'preview' ? 'preview' : 'stable'

export interface UpdateRelease {
  readonly version: string
  readonly url: string
}

export type UpdateInstall = 'page' | 'downloading' | 'ready'

export interface UpdateStatus {
  readonly on: boolean
  readonly auto: boolean
  readonly install: UpdateInstall
  readonly available: UpdateRelease | null
  readonly updateChannel: UpdateChannel
  readonly previewBuild: boolean
  readonly previewUnavailable: boolean
  readonly reinstall: UpdateRelease | null
}

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-preview\.(0|[1-9]\d*))?$/

function parts(version: string): readonly bigint[] | null {
  const match = version.length <= 80 ? VERSION.exec(version) : null
  if (!match) return null
  const [, major, minor, patch, build] = match
  // A final release follows all previews with the same major/minor/patch.
  return [BigInt(major), BigInt(minor), BigInt(patch), build === undefined ? 1n : 0n, BigInt(build ?? 0)]
}

export function isPreviewVersion(version: string): boolean {
  return VERSION.exec(version)?.[4] !== undefined
}

export function isNewer(candidate: string, current: string): boolean {
  const next = parts(candidate)
  const now = parts(current)
  if (next === null || now === null) return false
  const differs = next.findIndex((part, i) => part !== now[i])
  return differs >= 0 && next[differs] > now[differs]
}

export function releaseVerdict(channel: UpdateChannel, running: string, candidate: string): 'update' | 'reinstall' | 'current' {
  if (isPreviewVersion(candidate) !== (channel === 'preview')) return 'current'
  if (isNewer(candidate, running)) return 'update'
  return channel === 'stable' && isPreviewVersion(running) && isNewer(running, candidate) ? 'reinstall' : 'current'
}

/** Only this repository's release pages can be opened from update status. */
export function parseUpdateRelease(raw: unknown): UpdateRelease | null {
  const r = raw as Partial<UpdateRelease> | null
  if (typeof r?.version !== 'string' || typeof r.url !== 'string') return null
  return parts(r.version) !== null && r.url.startsWith(RELEASE_PAGES) ? { version: r.version, url: r.url } : null
}

export function readRelease(raw: unknown, channel: UpdateChannel = 'stable'): UpdateRelease | null {
  const r = raw as { tag_name?: unknown; html_url?: unknown; draft?: unknown; prerelease?: unknown } | null
  if (typeof r?.tag_name !== 'string' || r.draft === true || (r.prerelease === true) !== (channel === 'preview')) return null
  const version = r.tag_name.replace(/^v/, '')
  if (isPreviewVersion(version) !== (channel === 'preview')) return null
  return parseUpdateRelease({ version, url: r.html_url })
}

export function readChannelRelease(channel: UpdateChannel, raw: unknown): UpdateRelease | null {
  if (channel === 'stable') return readRelease(raw)
  if (!Array.isArray(raw)) return null
  return raw.reduce<UpdateRelease | null>((latest, entry) => {
    const release = readRelease(entry, channel)
    return release !== null && (latest === null || isNewer(release.version, latest.version)) ? release : latest
  }, null)
}

/** A status off the desktop bridge. Older bridges report the stable channel. */
export function parseUpdateStatus(raw: unknown): UpdateStatus | null {
  const s = raw as Partial<UpdateStatus> | null
  if (typeof s?.on !== 'boolean') return null
  const install = s.install === 'downloading' || s.install === 'ready' ? s.install : 'page'
  return {
    on: s.on, auto: s.auto === true, install, available: parseUpdateRelease(s.available),
    updateChannel: updateChannelOf(s.updateChannel), previewBuild: s.previewBuild === true,
    previewUnavailable: s.previewUnavailable === true, reinstall: parseUpdateRelease(s.reinstall)
  }
}
