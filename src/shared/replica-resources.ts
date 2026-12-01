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
 * serves the bytes on the card's own sealed route
 * (`/api/browser/<id>/replica/res?gen&ref`); the phone turns each into a
 * `blob:` URL before the snapshot is mounted.
 *
 * ONLY WHAT THE PAGE ITSELF LOADS IS A RESOURCE. A link's href is a place to go,
 * not something to show: fetched, it would be the Mac's Chrome GETting every
 * link on the page with the owner's cookies (a `/logout`, a `?delete=1`). So
 * `<a>`, `<area>`, `<base>`, a frame's `src` and a `<link>` that is not a
 * stylesheet, an icon or a preloaded picture/font/style get REPLICA_INERT_LINK
 * instead: still "a link" to the copy (a tap on it is an intent by node id),
 * never a URL and never a ref. An attribute change does not name its element,
 * so an `href` there is treated as a link too.
 *
 * The id is a hash of the URL, so the same image is one ref and the map never
 * leaves the Mac. Nothing here fetches anything — main/replica/replica-resources.ts
 * decides what a ref's bytes are.
 */

export const REPLICA_REF_PREFIX = 'cookrewref:'
/** What a link's href becomes in the copy: an address no one can fetch or follow. */
export const REPLICA_INERT_LINK = 'cookrewlink:'
/** One resource is at most this big; larger ones are skipped (the picture shows a gap). */
export const REPLICA_RESOURCE_MAX = 4 * 1024 * 1024
/** Resources one document may ask for. */
export const REPLICA_RESOURCES_MAX = 400

const CSS_URL = /url\((['"]?)([^'")]+)\1\)/g
const REF = /^[0-9a-f]{8}$/
const RESOURCE_PATH = /^\/api\/browser\/([^/?#]+)\/replica\/res$/

/** A ref for a URL: stable, opaque, and cheap (FNV-1a over the salt and the URL, 8 hex). */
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

type Treatment = 'resource' | 'link' | 'keep'

const LINK_TAGS = new Set(['a', 'area', 'base', 'iframe', 'frame'])
const LINK_RESOURCE_REL = /(^|\s)(stylesheet|icon|apple-touch-icon|mask-icon)(\s|$)/i
const PRELOAD_AS = new Set(['image', 'font', 'style'])

const text = (value: AttributeBag[string] | undefined): string => (typeof value === 'string' ? value.toLowerCase() : '')

/** Is this `<link>` one the page loads to draw itself (a stylesheet, an icon, a preloaded picture/font/style)? */
const linkLoads = (attributes: AttributeBag): boolean =>
  LINK_RESOURCE_REL.test(text(attributes.rel)) || (/(^|\s)preload(\s|$)/.test(text(attributes.rel)) && PRELOAD_AS.has(text(attributes.as)))

/**
 * What one URL-bearing attribute is on this element. `tag` is null for an
 * attribute change, which does not say what it changed: a picture's src there is
 * still a resource, an href is a link.
 */
function treatmentOf(name: string, tag: string | null, attributes: AttributeBag): Treatment {
  // rrweb's name for a cross-origin frame's src: a document's address, never a resource, whatever names it.
  if (name === 'rr_src') return 'link'
  if (tag !== null && LINK_TAGS.has(tag)) return name === 'style' ? 'keep' : 'link'
  if (name === 'href' || name === 'xlink:href') {
    if (tag === 'link') return linkLoads(attributes) ? 'resource' : 'link'
    return tag === 'image' || tag === 'use' || tag === 'feimage' ? 'resource' : 'link'
  }
  return 'resource'
}

const URL_ATTRIBUTES = ['src', 'srcset', 'poster', 'href', 'xlink:href', 'data-src', 'rr_src'] as const

function rewriteAttributes(attributes: AttributeBag, tag: string | null, ref: (url: string) => string): AttributeBag {
  const out: AttributeBag = { ...attributes }
  for (const name of URL_ATTRIBUTES) {
    const value = out[name]
    if (typeof value !== 'string') continue
    const treatment = treatmentOf(name, tag, attributes)
    if (treatment === 'link') {
      if (isTunneledUrl(value)) out[name] = REPLICA_INERT_LINK
      continue
    }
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
  // CSS: an inline style, and the stylesheet rrweb inlined into a <link> (inlineStylesheet).
  for (const name of ['style', '_cssText']) {
    const css = out[name]
    if (typeof css === 'string' && css.includes('url(')) out[name] = rewriteCss(css, ref)
  }
  return out
}

/**
 * URLs in one recorded event (a full snapshot's node tree, or an incremental
 * batch's added nodes, attribute changes, text changes and stylesheet rules),
 * with a rewritten copy of the event. The same URL always gets the same ref.
 * `salt` keeps one card's refs apart from another's, so a ref from a card the
 * phone may not see opens nothing here.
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
  const css = (value: unknown): unknown => (typeof value === 'string' && value.includes('url(') ? rewriteCss(value, ref) : value)
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit)
    if (typeof value !== 'object' || value === null) return value
    const record = value as Record<string, unknown>
    const tag = typeof record.tagName === 'string' ? record.tagName.toLowerCase() : null
    // A CSSOM declaration (rrweb StyleDeclaration: {property, value}).
    const declaration = typeof record.property === 'string'
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(record)) {
      if (key === 'attributes' && typeof inner === 'object' && inner !== null && !Array.isArray(inner)) {
        out.attributes = rewriteAttributes(inner as AttributeBag, tag, ref)
      } else if (key === 'textContent' || key === 'text' || key === 'rule' || (key === 'value' && declaration)) {
        out[key] = css(inner)
      } else if (key === 'texts' && Array.isArray(inner)) {
        out.texts = inner.map((one: unknown) =>
          typeof one === 'object' && one !== null ? { ...(one as Record<string, unknown>), value: css((one as Record<string, unknown>).value) } : one
        )
      } else out[key] = visit(inner)
    }
    return out
  }
  return { event: visit(event), found }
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

/** Where a phone fetches one ref of one gen: beside the card's replica socket. */
export const replicaResourcePath = (browserId: string, gen: number, ref: string): string =>
  `/api/browser/${encodeURIComponent(browserId)}/replica/res?gen=${gen}&ref=${ref}`

export const isReplicaResourcePath = (pathname: string): boolean => RESOURCE_PATH.test(pathname)

export interface ResourceAsk {
  readonly browserId: string
  readonly gen: number
  readonly ref: string
}

/** One ask read strictly: a card, a whole gen and a ref of 8 lowercase hex; null for anything else. */
export function readResourceAsk(pathname: string, query: URLSearchParams): ResourceAsk | null {
  const match = RESOURCE_PATH.exec(pathname)
  const genText = query.get('gen') ?? ''
  const ref = query.get('ref') ?? ''
  if (match === null || !/^\d{1,15}$/.test(genText) || !REF.test(ref)) return null
  let browserId: string
  try {
    browserId = decodeURIComponent(match[1] ?? '')
  } catch {
    return null
  }
  return browserId === '' ? null : { browserId, gen: Number(genText), ref }
}

const SERVABLE = /^(image\/[\w.+-]+|font\/[\w.+-]+|text\/css|application\/(octet-stream|font-[\w.+-]+|x-font-[\w.+-]+|vnd\.ms-fontobject))$/

/**
 * The type a resource travels and is drawn as, or null when it must not travel
 * at all: pictures, fonts, stylesheets, and untyped bytes. Never a page, a
 * script or data: nothing a frame could open as a document of its own.
 */
export function servableType(contentType: string | null | undefined): string | null {
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  if (type === '') return 'application/octet-stream'
  return SERVABLE.test(type) ? type : null
}
