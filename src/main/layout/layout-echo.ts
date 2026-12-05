/**
 * THE LAST SCRUB BEFORE ANYTHING GOES: every string the list will send is searched for a known visible secret
 * (main/layout/layout-secrets.ts) and blanked (review 2026-12-05).
 *
 * Scrubbing the strings table (layout-scrub.ts) catches a secret echoed as its own text. A page can still echo it
 * shaped: CSS text-transform uppercases it, `::after { content: attr(...) }` composes it again, a script calls
 * toUpperCase, spaces are put between characters, or the secret is split across <span>s. So the comparison here
 * is case-insensitive and whitespace-insensitive, matches ANY 4+ character run of a secret (not only its start),
 * and joins adjacent text runs of one line before matching (the same block wrapping the same word in spans).
 *
 * Only what is drawn is touched: text ops (kind 6) and an inline svg's own text; a font, a colour or an address
 * is not a secret's echo. Whitespace in the drawn string is kept; the characters that matched become bullets.
 */
import type { LayoutEntry, LayoutList, LayoutOp } from '../../shared/layout-list'
import { normalizeForEcho, normalizedText, type EchoText, type SecretBook } from './layout-secrets'

/** Runs on one line closer than this (CSS px) are one text for matching: a word wrapped in spans has no gap. */
const LINE_JOIN_PX = 32
/** Two runs share a line when their boxes' tops are within this many CSS px. */
const LINE_SLOP_PX = 2
/** Text ops and svg text one list may search; past it the list is not scrubbed (the converter refused it already). */
const MAX_RUNS = 40_000

interface DrawRun {
  readonly entry: number
  readonly op: number
  readonly text: string
  readonly x: number
  readonly y: number
}

const textOf = (op: LayoutOp): string => (typeof op[5] === 'string' ? op[5] : '')

/** Blank every character of `text` whose normalized position falls in one of `ranges` (normalized coordinates). */
function blank(text: string, norm: EchoText, ranges: readonly (readonly [number, number])[]): string {
  if (ranges.length === 0) return text
  let out = ''
  let last = 0
  for (const [a, b] of ranges) {
    for (let i = a; i < b; i += 1) {
      const at = norm.at[i]
      if (at === undefined || at < last) continue
      out += text.slice(last, at) + '•'
      last = at + 1
    }
  }
  return out + text.slice(last)
}

/** The ranges of `book`'s secrets in one normalized text. */
const matches = (book: SecretBook, text: string): [number, number][] => book.matchRanges(text)

const unite = (ranges: [number, number][]): [number, number][] => {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  const out: [number, number][] = []
  for (const range of sorted) {
    const last = out[out.length - 1]
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1])
    else out.push([range[0], range[1]])
  }
  return out
}

/** A list as it may be drawn: every text run scrubbed, and runs of one line joined for the match. */
export function scrubOutgoing(list: LayoutList, book: SecretBook): LayoutList {
  if (!book.hasEchoes()) return list
  const runs: DrawRun[] = []
  for (let e = 0; e < list.e.length; e += 1) {
    const entry = list.e[e]
    for (let o = 0; o < entry.o.length; o += 1) {
      const op = entry.o[o]
      if (op[0] !== 6) continue
      const text = textOf(op)
      if (text.trim() === '') continue
      runs.push({ entry: e, op: o, text, x: Number(op[1]), y: Number(op[2]) })
      if (runs.length > MAX_RUNS) return list
    }
  }
  const changed = new Map<string, string>()

  // One line at a time: runs sorted by x, joined while they are close (a word split across spans reads whole).
  const byLine = new Map<number, DrawRun[]>()
  for (const run of runs) {
    const key = Math.round(run.y / LINE_SLOP_PX)
    const line = byLine.get(key)
    if (line) line.push(run)
    else byLine.set(key, [run])
  }
  for (const line of byLine.values()) {
    line.sort((a, b) => a.x - b.x)
    let group: DrawRun[] = []
    let end = Number.NEGATIVE_INFINITY
    const flush = (): void => {
      if (group.length === 0) return
      // A single run was already scrubbed with the same matcher over the strings table: only joined runs add anything.
      if (group.length > 1) {
        const norms = group.map((run) => normalizedText(run.text))
        const ranges = unite(matches(book, norms.join('')))
        if (ranges.length > 0) {
          let at = 0
          for (let g = 0; g < group.length; g += 1) {
            const run = group[g]
            const mine: [number, number][] = []
            for (const [a, b] of ranges) {
              const start = Math.max(a, at)
              const stop = Math.min(b, at + norms[g].length)
              if (stop > start) mine.push([start - at, stop - at])
            }
            // The index back to the original is made only for a run this match actually covers.
            if (mine.length > 0) {
              const next = blank(run.text, normalizeForEcho(run.text), mine)
              if (next !== run.text) changed.set(`${run.entry}/${run.op}`, next)
            }
            at += norms[g].length
          }
        }
      }
      group = []
    }
    for (const run of line) {
      if (group.length > 0 && run.x - end > LINE_JOIN_PX) flush()
      group.push(run)
      end = Math.max(end, run.x + run.text.length * 8)
    }
    flush()
  }
  // An inline svg's own text (an icon's <text>, a rebuilt label) is drawn too: the table's markup is scrubbed.
  const svgs = list.svgs.map(([id, markup]) => {
    const next = scrubSvgText(markup, book)
    return (next === markup ? [id, markup] : [id, next]) as readonly [number, string]
  })
  const svgChanged = svgs.some(([, markup], i) => markup !== list.svgs[i][1])
  if (changed.size === 0 && !svgChanged) return list
  const entries: LayoutEntry[] = list.e.map((entry, e) => {
    let ops: LayoutOp[] | null = null
    entry.o.forEach((op, o) => {
      const next = changed.get(`${e}/${o}`)
      if (next === undefined) return
      ops ??= [...entry.o]
      ops[o] = op.map((value, i) => (i === 5 ? next : value))
    })
    return ops === null ? entry : { ...entry, o: ops }
  })
  return { ...list, e: entries, svgs }
}

/** A string drawn from the card's screen (an svg's text, gone through the echo scrub too). */
export function scrubSvgText(markup: string, book: SecretBook): string {
  if (!book.hasEchoes() || !markup.includes('>')) return markup
  return markup.replace(/>([^<]+)</g, (whole, text: string) => {
    const norm = normalizeForEcho(text)
    const next = blank(text, norm, unite(matches(book, norm.text)))
    return next === text ? whole : `>${next}<`
  })
}
