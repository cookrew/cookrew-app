import { readFileSync } from 'node:fs'
import {
  isPreviewVersion, parseUpdateRelease, readChannelRelease, releaseVerdict, updateChannelOf,
  PREVIEW_RELEASES_API, RELEASES_API, type UpdateChannel, type UpdateRelease, type UpdateStatus
} from '../shared/update-check'
import { writeFileAtomic } from './atomic-file'

export const BOOT_DELAY_MS = 30_000
export const CHECK_EVERY_MS = 6 * 60 * 60_000
export const RETRY_MS = 60 * 60_000
const ANSWER_DEADLINE_MS = 10_000

interface Saved {
  readonly on: boolean
  readonly checkedAt: number
  readonly latest: UpdateRelease | null
  readonly updateChannel: UpdateChannel
}

function readSaved(file: string): Saved {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<Record<keyof Saved, unknown>> | null
    const updateChannel = updateChannelOf(raw?.updateChannel)
    const latest = parseUpdateRelease(raw?.latest)
    return {
      on: raw?.on !== false,
      checkedAt: typeof raw?.checkedAt === 'number' && Number.isFinite(raw.checkedAt) ? raw.checkedAt : 0,
      latest: latest !== null && isPreviewVersion(latest.version) === (updateChannel === 'preview') ? latest : null,
      updateChannel
    }
  } catch {
    return { on: true, checkedAt: 0, latest: null, updateChannel: 'stable' }
  }
}

export interface UpdateInstaller {
  supported(): Promise<boolean>
  /** Stages only the selected release. */
  fetch(release: UpdateRelease, channel: UpdateChannel): Promise<string | null>
  /** Disarms a previous download when the channel or automation changes. */
  discard?(): void
  install(): void
}

export interface UpdateCheckDeps {
  readonly version: string
  readonly installer?: UpdateInstaller
  readonly file: string
  fetch(url: string, init: RequestInit): Promise<Response>
  publish(status: UpdateStatus): void
  now?: () => number
  schedule?: (fn: () => void, ms: number) => () => void
}

export interface UpdateCheck {
  start(): void
  stop(): void
  status(): UpdateStatus
  setOn(on: boolean): UpdateStatus
  setChannel(channel: UpdateChannel): UpdateStatus
  checkNow(): void
  restart(): boolean
}

const timer = (fn: () => void, ms: number): (() => void) => {
  const handle = setTimeout(fn, ms)
  handle.unref()
  return () => clearTimeout(handle)
}

async function askGitHub(fetcher: UpdateCheckDeps['fetch'], channel: UpdateChannel): Promise<UpdateRelease | null> {
  const response = await fetcher(channel === 'preview' ? PREVIEW_RELEASES_API : RELEASES_API, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Cookrew-update-check' },
    signal: AbortSignal.timeout(ANSWER_DEADLINE_MS)
  })
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
  return readChannelRelease(channel, await response.json())
}

export function createUpdateCheck(deps: UpdateCheckDeps): UpdateCheck {
  const now = deps.now ?? Date.now
  const schedule = deps.schedule ?? timer
  let saved = readSaved(deps.file)
  let cancel: (() => void) | null = null
  let asking = 0
  let selection = 0
  let auto = false
  let answered = false
  let manuallyChecked = false
  let previewUnavailable = false
  let fetching: string | null = null
  let held: string | null = null

  const remember = (next: Saved): void => {
    saved = next
    try {
      writeFileAtomic(deps.file, JSON.stringify(next))
    } catch (error) {
      console.error('[cookrew] could not save the update check:', error)
    }
  }

  const verdict = (): ReturnType<typeof releaseVerdict> =>
    saved.latest === null ? 'current' : releaseVerdict(saved.updateChannel, deps.version, saved.latest.version)

  const available = (): UpdateRelease | null => (saved.on || manuallyChecked) && verdict() === 'update' ? saved.latest : null

  const status = (): UpdateStatus => {
    const release = available()
    const install = release === null || !saved.on ? 'page' : release.version === held ? 'ready' : release.version === fetching ? 'downloading' : 'page'
    return {
      on: saved.on, auto, install, available: release, updateChannel: saved.updateChannel,
      previewBuild: isPreviewVersion(deps.version), previewUnavailable, reinstall: verdict() === 'reinstall' ? saved.latest : null
    }
  }

  const download = async (installer: UpdateInstaller, release: UpdateRelease): Promise<void> => {
    const selected = selection
    fetching = release.version
    deps.publish(status())
    const got = await installer.fetch(release, saved.updateChannel).catch((error: unknown) => {
      console.error('[cookrew] could not download the update:', error)
      return null
    })
    fetching = null
    const same = selection === selected && saved.on && available()?.version === release.version
    held = same && got === release.version ? got : null
    if (held === null) installer.discard?.()
    deps.publish(status())
    if (!same) take()
  }

  function take(): void {
    const release = available()
    if (saved.on && auto && deps.installer && release !== null && fetching === null && held !== release.version) {
      void download(deps.installer, release)
    }
  }

  const next = (ms: number, manual = false): void => {
    cancel?.()
    cancel = schedule(() => {
      cancel = null
      void ask(manual)
    }, ms)
  }

  async function ask(manual: boolean): Promise<void> {
    const mine = ++asking
    const answer = await askGitHub(deps.fetch, saved.updateChannel).catch(() => null)
    if (mine !== asking) return
    if (answer === null) {
      if (saved.updateChannel === 'preview') {
        previewUnavailable = true
        deps.publish(status())
      }
      if (saved.on) next(RETRY_MS)
      return
    }
    answered = true
    manuallyChecked = manual && !saved.on
    previewUnavailable = false
    if (held !== null && held !== answer.version) {
      held = null
      deps.installer?.discard?.()
    }
    remember({ ...saved, checkedAt: now(), latest: answer })
    deps.publish(status())
    take()
    if (saved.on) next(CHECK_EVERY_MS)
  }

  const stop = (): void => {
    asking += 1
    cancel?.()
    cancel = null
  }

  const clearDownload = (): void => {
    selection += 1
    held = null
    deps.installer?.discard?.()
  }

  return {
    start() {
      if (deps.installer) {
        void deps.installer.supported().catch(() => false).then((can) => {
          auto = can
          deps.publish(status())
          if (answered) take()
        })
      }
      if (!saved.on) return
      const known = deps.installer && available() !== null
      next(known ? BOOT_DELAY_MS : Math.max(BOOT_DELAY_MS, saved.checkedAt + CHECK_EVERY_MS - now()))
    },
    stop,
    status,
    setOn(on) {
      if (on === saved.on) return status()
      stop()
      manuallyChecked = false
      remember({ ...saved, on })
      if (on) next(0)
      else clearDownload()
      return status()
    },
    setChannel(updateChannel) {
      if (updateChannel === saved.updateChannel) return status()
      stop()
      clearDownload()
      manuallyChecked = false
      previewUnavailable = false
      remember({ ...saved, updateChannel, checkedAt: 0, latest: null })
      next(0, true)
      return status()
    },
    checkNow() {
      stop()
      next(0, true)
    },
    restart() {
      if (!saved.on || held === null || held !== available()?.version || !deps.installer) return false
      deps.installer.install()
      return true
    }
  }
}
