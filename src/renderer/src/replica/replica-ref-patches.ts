/**
 * WHAT IS STILL TO BE PUT INTO THE COPY ON SCREEN, BY REF (replica-apply.ts
 * keeps one, for the gen drawn).
 *
 * Every attribute drawn without a ref that is on its way is a site
 * (replica-placeholder.ts), filed under each ref it waits for; refs left in CSS
 * text are filed apart. When refs settle, `take` works out one patch for all of
 * them (replica-patch.ts): the new value of every site that named one, and the
 * blob: URL of each for the stylesheet rules. A ref is taken once: a site is
 * dropped once nothing it waits for is still coming, and a ref that failed
 * leaves its placeholder.
 *
 * A step that sets an attribute again makes the site drawn before for it out of
 * date: it is dropped, so a picture that arrives late never undoes a change.
 * A newer gen, or the copy falling back, drops everything (`reset`).
 * At most REPLICA_PATCH_SITES_MAX sites are kept; beyond, placeholders stay.
 */
import { REPLICA_RESOURCES_MAX } from '../../../shared/replica-resources'
import type { ReplicaPatch } from './replica-patch'
import { drawAttribute, type Placed, type RefSite, type UrlOf } from './replica-placeholder'

export const REPLICA_PATCH_SITES_MAX = 10 * REPLICA_RESOURCES_MAX

export interface RefPatches {
  /** The gen the sites are for, or null when there are none. */
  gen(): number | null
  /** Drop everything; the next sites are `gen`'s. */
  reset(gen: number | null): void
  /** Is anything still waiting? (A step that sets attributes may make it out of date.) */
  waiting(): boolean
  /** A drawn step's sites and CSS refs, for the refs `coming`. */
  record(placed: Placed, coming: ReadonlySet<string>): void
  /** A ref settled: its blob: URL, or null for one that will not come. */
  settle(ref: string, url: string | null): void
  /** One patch for everything settled since the last take; null when there is nothing to put in. */
  take(urlOf: UrlOf): ReplicaPatch | null
}

const keyOf = (site: Pick<RefSite, 'id' | 'name'>): string => `${site.id}:${site.name}`

export function createRefPatches(): RefPatches {
  let gen: number | null = null
  const sites = new Map<string, RefSite>()
  const byRef = new Map<string, Set<string>>()
  const css = new Set<string>()
  const arrived = new Map<string, string | null>()

  const drop = (key: string): void => {
    const site = sites.get(key)
    if (site === undefined) return
    sites.delete(key)
    for (const ref of site.refs) byRef.get(ref)?.delete(key)
  }

  /** Is the site still waiting for any of its refs? */
  const stillWaits = (key: string, site: RefSite): boolean => site.refs.some((ref) => byRef.get(ref)?.has(key) === true)

  const file = (site: RefSite, coming: ReadonlySet<string>): void => {
    const refs = site.refs.filter((ref) => coming.has(ref))
    if (refs.length === 0 || sites.size >= REPLICA_PATCH_SITES_MAX) return
    const key = keyOf(site)
    sites.set(key, { ...site, refs })
    for (const ref of refs) byRef.set(ref, (byRef.get(ref) ?? new Set()).add(key))
  }

  return {
    gen: () => gen,
    reset: (next) => {
      gen = next
      sites.clear()
      byRef.clear()
      css.clear()
      arrived.clear()
    },
    waiting: () => sites.size > 0 || css.size > 0,
    record: (placed, coming) => {
      for (const key of placed.touched) drop(key)
      for (const site of placed.sites) file(site, coming)
      for (const ref of placed.css) if (coming.has(ref) && css.size < REPLICA_RESOURCES_MAX) css.add(ref)
    },
    settle: (ref, url) => {
      if (byRef.has(ref) || css.has(ref)) arrived.set(ref, url)
    },
    take: (urlOf) => {
      if (arrived.size === 0) return null
      // The sites to redraw: every one that named a ref that came.
      const redraw = new Map<string, RefSite>()
      const cssUrls = new Map<string, string>()
      for (const [ref, url] of arrived) {
        const keys = [...(byRef.get(ref) ?? [])]
        byRef.delete(ref)
        for (const key of keys) {
          const site = sites.get(key)
          if (site === undefined) continue
          if (url !== null) redraw.set(key, site)
          // Waiting for nothing more: taken for good.
          if (!stillWaits(key, site)) sites.delete(key)
        }
        if (css.delete(ref) && url !== null) cssUrls.set(ref, url)
      }
      arrived.clear()
      const attributes = [...redraw.values()].map((site) => ({ id: site.id, name: site.name, value: drawAttribute(site.name, site.raw, urlOf) }))
      return attributes.length > 0 || cssUrls.size > 0 ? { attributes, css: cssUrls } : null
    }
  }
}
