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
import { normalizeForEcho, type SecretBook } from './layout-secrets'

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
function blank(text: string, ranges: readonly (readonly [number, number])[], from: number): string {
  if (ranges.length === 0) return text
  let out = ''
  let last = 0
  const norm = normalizeForEcho(text)
  for (const [a, b] of ranges) {
    for (let i = a; i < b; i += 1) {
      const at = norm.at[i]
      if (at === undefined || at < last) continue
      out += text.slice(last, at) + '•'
      last = at + 1
    }
  }
  void from
  return out + text.slice(last)
}

/** The ranges of `book`'s secrets in one normalized text. */
function matches(book: SecretBook, text: string): [number, number][] {
  const grams = book.grams()
  if (grams.size === 0) return []
  const out: [number, number][] = []
  for (let i = 0; i + 4 <= text.length; i += 1) {
    const found = grams.get(text.slice(i, i + 4))
    if (found === undefined) continue
    let best = 4
    for (const one of found) {
      let length = 4
      while (
        i + length < text.length &&
        one.offset + length < one.value.length &&
        text.charAt(i + length) === one.value.charAt(one.offset + length)
      ) {
        length += 1
      }
      if (length > best) best = length
    }
    out.push([i, i + best])
    i += best - 1
  }
  return out
}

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
  const rangeOf = (text: string): [number, number][] => unite(matches(book, normalizeForEcho(text).text))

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
      const joined = group.map((run) => normalizeForEcho(run.text).text).join('')
      const ranges = unite(matches(book, joined))
      if (ranges.length > 0) {
        let at = 0
        for (const run of group) {
          const norm = normalizeForEcho(run.text)
          const mine: [number, number][] = []
          for (const [a, b] of ranges) {
            const start = Math.max(a, at)
            const stop = Math.min(b, at + norm.text.length)
            if (stop > start) mine.push([start - at, stop - at])
          }
          const next = blank(run.text, mine, 0)
          if (next !== run.text) changed.set(`${run.entry}/${run.op}`, next)
          at += norm.text.length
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
  // A run alone has no neighbour, but a secret wholly inside it still goes.
  for (const run of runs) {
    const key = `${run.entry}/${run.op}`
    if (changed.has(key)) continue
    const next = blank(run.text, rangeOf(run.text), 0)
    if (next !== run.text) changed.set(key, next)
  }
  // An inline svg's own text (an icon's <text>, a rebuilt path label) is drawn too: its text nodes are scrubbed.
  for (let e = 0; e < list.e.length; e += 1) {
    const entry = list.e[e]
    entry.o.forEach((op, o) => {
      if (op[0] !== 8 || typeof op[5] !== 'string') return
      const next = scrubSvgText(op[5] as string, book)
      if (next !== op[5]) changed.set(`${e}/${o}`, next)
    })
  }
  if (changed.size === 0) return list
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
  return { ...list, e: entries }
}

/** A string drawn from the card's screen (an svg's text, gone through the echo scrub too). */
export function scrubSvgText(markup: string, book: SecretBook): string {
  if (!book.hasEchoes() || !markup.includes('>')) return markup
  return markup.replace(/>([^<]+)</g, (whole, text: string) => {
    const next = blank(text, unite(matches(book, normalizeForEcho(text).text)), 0)
    return next === text ? whole : `>${next}<`
  })
}
