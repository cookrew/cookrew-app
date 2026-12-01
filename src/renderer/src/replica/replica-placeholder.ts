/**
 * A REF THE PHONE DOES NOT HOLD YET IS DRAWN AS A HARMLESS PLACEHOLDER
 * (QA 2026-12-01: a copy is drawn before its pictures, never held for them).
 *
 * Every `cookrewref:<ref>` the phone holds a blob for is drawn as that blob:
 * URL. One it does not hold yet is drawn by where it is:
 *
 *   an attribute (src, poster, href...)  a 1x1 transparent GIF (`data:`, the
 *                                        copy's policy allows it): no broken
 *                                        picture, no request;
 *   a srcset                             without that candidate (none left: an
 *                                        empty srcset, so the src is used);
 *   an inline style                      `none` in place of its `url(...)`: the
 *                                        element keeps its box;
 *   any CSS text (a <style>, a rule)     the ref as it came: the policy loads
 *                                        nothing from it, and the rule is
 *                                        rewritten once the blob comes
 *                                        (replica-patch.ts).
 *
 * Each attribute drawn without a ref is a SITE (the recorded node id, the
 * attribute, its value as recorded), so the picture can be put in that node
 * when it arrives. Events that name no ref are handed back as they came.
 */
import { REPLICA_REF_PREFIX } from '../../../shared/replica-resources'
import type { RecordedEvent } from './replica-apply'

/** A 1x1 transparent GIF. */
export const REPLICA_PLACEHOLDER_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/** The blob: URL the phone holds for a ref, or null. */
export type UrlOf = (ref: string) => string | null

/** One attribute of the copy drawn without some of its refs. */
export interface RefSite {
  /** The recorded node id (rrweb's mirror). */
  readonly id: number
  readonly name: string
  /** The value as it came, refs and all. */
  readonly raw: string
  /** The refs it was drawn without. */
  readonly refs: readonly string[]
}

export interface Placed {
  readonly events: readonly RecordedEvent[]
  readonly sites: readonly RefSite[]
  /** Every ref the step names, held or not. */
  readonly named: ReadonlySet<string>
  /** Refs left as they came in CSS text: a rule to rewrite when they come. */
  readonly css: ReadonlySet<string>
  /** `id:name` of every attribute the step sets: a site drawn before for one of these is out of date. */
  readonly touched: readonly string[]
}

const REF_TEXT = /cookrewref:([0-9a-f]{8})/g
const STYLE_URL = /url\(\s*(['"]?)cookrewref:([0-9a-f]{8})\1\s*\)/g
/** Attributes whose value is CSS text kept as it is: rrweb's inlined stylesheet. */
const CSS_ATTRIBUTES = new Set(['_cssText'])

const refsOf = (text: string): string[] => [...text.matchAll(REF_TEXT)].map((match) => match[1] as string)

/** Every ref the phone holds put in as its blob: URL; the rest as they came. */
export const substituteHeld = (text: string, urlOf: UrlOf): string => text.replace(REF_TEXT, (whole, ref: string) => urlOf(ref) ?? whole)

const drawSrcset = (value: string, urlOf: UrlOf): string =>
  value
    .split(',')
    .map((candidate) => substituteHeld(candidate.trim(), urlOf))
    .filter((candidate) => candidate !== '' && !candidate.includes(REPLICA_REF_PREFIX))
    .join(', ')

/** One attribute's value as the copy should show it now. */
export function drawAttribute(name: string, raw: string, urlOf: UrlOf): string {
  if (!raw.includes(REPLICA_REF_PREFIX) || CSS_ATTRIBUTES.has(name)) return substituteHeld(raw, urlOf)
  if (name === 'srcset') return drawSrcset(raw, urlOf)
  if (name === 'style') return substituteHeld(raw.replace(STYLE_URL, (whole, _quote: string, ref: string) => (urlOf(ref) === null ? 'none' : whole)), urlOf)
  return substituteHeld(raw, urlOf).replace(REF_TEXT, REPLICA_PLACEHOLDER_IMAGE)
}

interface Walk {
  readonly urlOf: UrlOf
  readonly sites: RefSite[]
  readonly named: Set<string>
  readonly css: Set<string>
  readonly touched: string[]
}

const drawBag = (bag: Record<string, unknown>, id: number | null, walk: Walk): Record<string, unknown> => {
  let out: Record<string, unknown> | null = null
  for (const [name, value] of Object.entries(bag)) {
    if (id !== null) walk.touched.push(`${id}:${name}`)
    if (typeof value !== 'string' || !value.includes(REPLICA_REF_PREFIX)) continue
    const refs = refsOf(value)
    for (const ref of refs) walk.named.add(ref)
    const missing = refs.filter((ref) => walk.urlOf(ref) === null)
    if (CSS_ATTRIBUTES.has(name)) for (const ref of missing) walk.css.add(ref)
    else if (id !== null && missing.length > 0) walk.sites.push({ id, name, raw: value, refs: [...new Set(missing)] })
    out = { ...(out ?? bag), [name]: drawAttribute(name, value, walk.urlOf) }
  }
  return out ?? bag
}

const drawText = (text: string, walk: Walk): string => {
  for (const ref of refsOf(text)) {
    walk.named.add(ref)
    if (walk.urlOf(ref) === null) walk.css.add(ref)
  }
  return substituteHeld(text, walk.urlOf)
}

/** A copy of `value` with every ref drawn; the same object where nothing changed. */
function visit(value: unknown, walk: Walk): unknown {
  if (typeof value === 'string') return value.includes(REPLICA_REF_PREFIX) ? drawText(value, walk) : value
  if (Array.isArray(value)) {
    const out = value.map((one) => visit(one, walk))
    return out.some((one, at) => one !== value[at]) ? out : value
  }
  if (typeof value !== 'object' || value === null) return value
  const record = value as Record<string, unknown>
  const id = typeof record.id === 'number' ? record.id : null
  let out: Record<string, unknown> | null = null
  for (const [key, inner] of Object.entries(record)) {
    const bag = key === 'attributes' && typeof inner === 'object' && inner !== null && !Array.isArray(inner)
    const next = bag ? drawBag(inner as Record<string, unknown>, id, walk) : visit(inner, walk)
    if (next !== inner) out = { ...(out ?? record), [key]: next }
  }
  return out ?? record
}

/** A step's events with every ref drawn as the phone can draw it now, and what is left to put in later. */
export function placehold(events: readonly RecordedEvent[], urlOf: UrlOf): Placed {
  const walk: Walk = { urlOf, sites: [], named: new Set(), css: new Set(), touched: [] }
  const drawn = visit(events, walk) as readonly RecordedEvent[]
  return { events: drawn, sites: walk.sites, named: walk.named, css: walk.css, touched: walk.touched }
}
