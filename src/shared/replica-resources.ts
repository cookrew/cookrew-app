/**
 * IMAGES AND FONTS IN A PAGE REPLICA, WITHOUT SHOWING THE PHONE A URL
 * (design section 3: the resource tunnel).
 *
 * A recorded page names its images, stylesheets, fonts and media by URL. Two
 * reasons those cannot travel as they are: the phone's copy is drawn under a
 * policy that allows only `blob:`/`data:` (so nothing may be fetched from the
 * site by the phone, which would leak the Mac's session and the phone's address
 * to the site), and a URL is content in its own right (a signed link, a token in
 * a query). So the Mac replaces every one with an opaque `cookrewref:<id>` and
 * serves the bytes on the card's own sealed route; the phone turns each into a
 * `blob:` URL before the snapshot is mounted.
 *
 * The id is a hash of the URL, so the same image is one ref and the map never
 * leaves the Mac. Nothing here fetches anything — `replica-resources.ts` on the
 * Mac decides what a ref's bytes are.
 */

export const REPLICA_REF_PREFIX = 'cookrewref:'
/** One resource is at most this big; larger ones are skipped (the picture shows a gap). */
export const REPLICA_RESOURCE_MAX = 4 * 1024 * 1024
/** Resources one document may ask for. */
export const REPLICA_RESOURCES_MAX = 400

const URL_ATTRIBUTES = ['src', 'srcset', 'poster', 'href', 'xlink:href', 'data-src'] as const
const CSS_URL = /url\((['"]?)([^'")]+)\1\)/g

/** A ref for a URL: stable, opaque, and cheap (FNV-1a over the URL, 16 hex). */
export function refFor(url: string, salt = ''): string {
  let hash = 0x811c9dc5
  const text = `${salt}\n${url}`
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** Is this a resource the tunnel should carry (not a data: URL, not an anchor, not javascript:)? */
export function isTunneledUrl(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith(REPLICA_REF_PREFIX)) return false
  if (/^(data|blob|javascript|about|mailto|tel):/i.test(trimmed)) return false
  return /^(https?:)?\/\//i.test(trimmed) || trimmed.startsWith('/')
}

/** Every URL inside a CSS text (a style attribute, or a <style> body). */
export function cssUrls(text: string): string[] {
  const found: string[] = []
  for (const match of text.matchAll(CSS_URL)) {
    const url = match[2]?.trim()
    if (url !== undefined && isTunneledUrl(url)) found.push(url)
  }
  return found
}

/** Replace every tunneled URL in a CSS text with its ref. */
export function rewriteCss(text: string, ref: (url: string) => string): string {
  return text.replace(CSS_URL, (whole, quote: string, url: string) => {
    const trimmed = url.trim()
    if (!isTunneledUrl(trimmed)) return whole
    return `url(${quote}${REPLICA_REF_PREFIX}${ref(trimmed)}${quote})`
  })
}

/** A recorded node's attributes, rewritten. */
export type AttributeBag = Record<string, string | number | boolean | null>

export interface ResourceFind {
  /** The ref the phone will ask for. */
  readonly ref: string
  /** What the Mac fetches it from — never sent. */
  readonly url: string
}

/**
 * URLs in one recorded event (a full snapshot's node tree, or an incremental
 * batch's added nodes and attribute changes), with a rewritten copy of the event.
 * The same URL always gets the same ref. `salt` keeps one card's refs apart from
 * another's, so a ref from a card the phone may not see opens nothing here.
 */
export function tunnelEvent(event: unknown, salt: string, into: Map<string, string>): { event: unknown; found: ResourceFind[] } {
  const found: ResourceFind[] = []
  const ref = (url: string): string => {
    const id = refFor(url, salt)
    if (!into.has(id)) {
      if (into.size >= REPLICA_RESOURCES_MAX) return id
      into.set(id, url)
      found.push({ ref: id, url })
    }
    return id
  }
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit)
    if (typeof value !== 'object' || value === null) return value
    const record = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(record)) {
      if (key === 'attributes' && typeof inner === 'object' && inner !== null && !Array.isArray(inner)) {
        out.attributes = rewriteAttributes(inner as AttributeBag, ref)
      } else if ((key === 'textContent' || key === 'text') && typeof inner === 'string') {
        out[key] = inner.includes('url(') ? rewriteCss(inner, ref) : inner
      } else out[key] = visit(inner)
    }
    return out
  }
  return { event: visit(event), found }
}

function rewriteAttributes(attributes: AttributeBag, ref: (url: string) => string): AttributeBag {
  const out: AttributeBag = { ...attributes }
  for (const name of URL_ATTRIBUTES) {
    const value = out[name]
    if (typeof value !== 'string') continue
    if (name === 'srcset') {
      out[name] = value
        .split(',')
        .map((entry) => {
          const [url, ...rest] = entry.trim().split(/\s+/)
          return url !== undefined && isTunneledUrl(url) ? [`${REPLICA_REF_PREFIX}${ref(url)}`, ...rest].join(' ') : entry.trim()
        })
        .join(', ')
      continue
    }
    if (isTunneledUrl(value)) out[name] = `${REPLICA_REF_PREFIX}${ref(value)}`
  }
  if (typeof out.style === 'string' && out.style.includes('url(')) out.style = rewriteCss(out.style, ref)
  return out
}

/** The refs an event names, for the phone's prefetch. */
export function refsIn(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) for (const entry of value) refsIn(entry, into)
  else if (typeof value === 'string') {
    // A string may hold one ref (an src) or several (a srcset, a style): read them all.
    if (value.includes(REPLICA_REF_PREFIX)) {
      for (const match of value.matchAll(/cookrewref:([0-9a-f]{8})/g)) if (match[1] !== undefined) into.add(match[1])
    }
  } else if (typeof value === 'object' && value !== null) {
    for (const inner of Object.values(value)) refsIn(inner, into)
  }
  return into
}
