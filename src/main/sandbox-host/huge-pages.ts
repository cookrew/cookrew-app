import { readFile } from 'node:fs/promises'

/**
 * WHAT THE MACHINE'S HUGE PAGES HOLD (2026-12-20).
 *
 * A sandbox's microVM takes its memory from the host's huge-page pool, and so
 * does a template build's. A pool that is short does not refuse the microVM:
 * it starts, then dies on its first missing page. So the host counts pages
 * before it offers or takes a sandbox, and always leaves a template build its
 * share, or a full host could never follow a release.
 *
 * A machine with no huge-page pool (HugePages_Total 0, or no /proc/meminfo)
 * says nothing here: null, and the fixed cap stands alone.
 */

/** A microVM's memory (sandbox/template/build.mjs · memoryMB) and what else it holds beside it. */
export const VM_MB = 2048
export const VM_SLACK_MB = 128
/** A template build's own microVM and snapshot (sandbox/host/template-follow.sh · BUILD_PAGES, 2 MiB pages). */
export const BUILD_MB = 2304

export interface HugePages {
  /** Megabytes in the pool, and in it free and not promised to anyone. */
  readonly totalMb: number
  readonly freeMb: number
}

const fieldOf = (text: string, name: string): number | null => {
  const found = text.match(new RegExp(`^${name}:\\s+(\\d+)`, 'm'))
  return found ? Number(found[1]) : null
}

/** /proc/meminfo's huge pages; null when it names no pool. */
export function parseHugePages(meminfo: string): HugePages | null {
  const total = fieldOf(meminfo, 'HugePages_Total')
  const free = fieldOf(meminfo, 'HugePages_Free')
  const pageKb = fieldOf(meminfo, 'Hugepagesize')
  if (total === null || free === null || pageKb === null || total === 0 || pageKb === 0) return null
  const reserved = fieldOf(meminfo, 'HugePages_Rsvd') ?? 0
  return { totalMb: (total * pageKb) / 1024, freeMb: (Math.max(0, free - reserved) * pageKb) / 1024 }
}

const perVm = VM_MB + VM_SLACK_MB

/** How many microVMs the pool holds at once, a template build's share left out. */
export const vmsHeld = (pages: HugePages): number => Math.max(0, Math.floor((pages.totalMb - BUILD_MB) / perVm))

/** How many more microVMs fit in what is free now. */
export const vmsFree = (pages: HugePages): number => Math.max(0, Math.floor(pages.freeMb / perVm))

/** This machine's pool, read now; null when it has none or it cannot be read. */
export async function readHugePages(file = '/proc/meminfo'): Promise<HugePages | null> {
  try {
    return parseHugePages(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}
