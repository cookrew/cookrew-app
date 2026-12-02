/**
 * EVERY ADDRESS A CSS TEXT NAMES, READ AS CSS READS IT (for replica-resources.ts).
 *
 * The tunnel used one regex, `url\((['"]?)([^'")]+)\1\)`, and so it missed
 * `url( "a)b.png" )`, `URL(…)`, an escaped name (`u\72l(…)`), an `@import`
 * by string, and the strings of `image-set()`/`image()`/`src()`: each of those
 * went to the phone as the site's own address. This is a small tokenizer over
 * the parts of CSS syntax that carry an address:
 *
 *   url( … ) and src( … )     unquoted (with escapes) or one quoted string;
 *   strings after @import, and inside image-set(), -webkit-image-set(), image();
 *   comments                  dropped (`/**\/`): a URL or a stray quote in one
 *                             must neither travel nor hide the rule after it.
 *
 * Everything else is copied byte for byte. A url( or a string that does not
 * end, or a url( whose argument is malformed, is cut off as CSS itself would
 * read it (a bad-url token), and becomes `onBad()` rather than the raw text.
 * Best effort: it does not promise a stylesheet carries no address in any
 * other form (a custom property holding a bare string, for one).
 */

/** What an address becomes: a replacement, or null to keep the text exactly as it was. */
export type CssAddressMap = (address: string) => string | null

const STRING_ADDRESS_FUNCTIONS = new Set(['image-set', '-webkit-image-set', 'image'])
const URL_FUNCTIONS = new Set(['url', 'src'])

const isSpace = (ch: string | undefined): boolean => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f'
const isNameChar = (ch: string | undefined): boolean => ch !== undefined && (/[A-Za-z0-9_-]/.test(ch) || ch.charCodeAt(0) >= 0x80)
const validEscape = (text: string, at: number): boolean => text[at] === '\\' && at + 1 < text.length && text[at + 1] !== '\n'

function isNameStart(text: string, at: number): boolean {
  const ch = text[at]
  if (ch === undefined) return false
  if (/[A-Za-z_]/.test(ch) || ch.charCodeAt(0) >= 0x80 || validEscape(text, at)) return true
  if (ch !== '-') return false
  const next = text[at + 1]
  return next === '-' || (next !== undefined && (/[A-Za-z_]/.test(next) || next.charCodeAt(0) >= 0x80)) || validEscape(text, at + 1)
}

/** One escape at `at` (a backslash): the character it stands for and how much text it took. */
function readEscape(text: string, at: number): { readonly char: string; readonly length: number } {
  const hex = /^[0-9a-fA-F]{1,6}/.exec(text.slice(at + 1, at + 7))?.[0]
  if (hex === undefined) return { char: text[at + 1] ?? '', length: 2 }
  let length = 1 + hex.length
  if (text[at + length] === '\r' && text[at + length + 1] === '\n') length += 2
  else if (isSpace(text[at + length])) length += 1
  const code = parseInt(hex, 16)
  const bad = code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
  return { char: bad ? '\uFFFD' : String.fromCodePoint(code), length }
}

function readName(text: string, at: number): { readonly value: string; readonly end: number } {
  let value = ''
  let i = at
  while (i < text.length) {
    if (validEscape(text, i)) {
      const escaped = readEscape(text, i)
      value += escaped.char
      i += escaped.length
    } else if (isNameChar(text[i])) {
      value += text[i]
      i += 1
    } else break
  }
  return { value, end: i }
}

/** A quoted string at `at`: its value, where it ends, and whether its closing quote was there. */
function readString(text: string, at: number): { readonly value: string; readonly end: number; readonly closed: boolean } {
  const quote = text[at]
  let value = ''
  let i = at + 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === quote) return { value, end: i + 1, closed: true }
    if (ch === '\n') return { value, end: i, closed: false }
    if (ch === '\\') {
      if (text[i + 1] === undefined) {
        i += 1
        continue
      }
      if (text[i + 1] === '\n') {
        i += 2
        continue
      }
      const escaped = readEscape(text, i)
      value += escaped.char
      i += escaped.length
      continue
    }
    value += ch
    i += 1
  }
  return { value, end: i, closed: false }
}

/** The rest of a bad url( up to its `)` (escapes skipped), as CSS consumes it. */
function skipBadUrl(text: string, at: number): number {
  let i = at
  while (i < text.length && text[i] !== ')') i += validEscape(text, i) ? readEscape(text, i).length : 1
  return Math.min(i + 1, text.length)
}

interface UrlArgument {
  readonly end: number
  /** The address, or null for a malformed or unterminated argument. */
  readonly value: string | null
  readonly quote: string
}

/** The argument of url( / src( starting right after the `(`. */
function readUrlArgument(text: string, at: number): UrlArgument {
  let i = at
  while (isSpace(text[i])) i += 1
  const first = text[i]
  if (first === '"' || first === "'") {
    const string = readString(text, i)
    let j = string.end
    while (isSpace(text[j])) j += 1
    if (!string.closed || text[j] !== ')') return { end: skipBadUrl(text, j), value: null, quote: first }
    return { end: j + 1, value: string.value, quote: first }
  }
  let value = ''
  while (i < text.length) {
    const ch = text[i]
    if (ch === ')') return { end: i + 1, value, quote: '' }
    if (isSpace(ch)) {
      let j = i
      while (isSpace(text[j])) j += 1
      if (text[j] === ')') return { end: j + 1, value, quote: '' }
      return { end: skipBadUrl(text, j), value: null, quote: '' }
    }
    if (ch === '"' || ch === "'" || ch === '(') return { end: skipBadUrl(text, i), value: null, quote: '' }
    if (ch === '\\') {
      if (!validEscape(text, i)) return { end: skipBadUrl(text, i + 1), value: null, quote: '' }
      const escaped = readEscape(text, i)
      value += escaped.char
      i += escaped.length
      continue
    }
    value += ch
    i += 1
  }
  return { end: text.length, value: null, quote: '' }
}

/**
 * `text` with every address it names passed through `map`; `onBad` stands in
 * for a url( or an address string that is malformed or does not end.
 */
export function rewriteCssAddresses(text: string, map: CssAddressMap, onBad: string): string {
  const out: string[] = []
  const functions: string[] = []
  let importing = false
  let i = 0
  while (i < text.length) {
    const ch = text[i] as string
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2)
      out.push('/**/')
      i = close < 0 ? text.length : close + 2
      continue
    }
    if (ch === '"' || ch === "'") {
      const string = readString(text, i)
      const addressed = importing || STRING_ADDRESS_FUNCTIONS.has(functions[functions.length - 1] ?? '')
      if (!addressed) out.push(text.slice(i, string.end))
      else if (!string.closed) out.push(`${ch}${onBad}${ch}`)
      else out.push(`${ch}${map(string.value) ?? text.slice(i + 1, string.end - 1)}${ch}`)
      importing = false
      i = string.end
      continue
    }
    if (ch === '@' && isNameStart(text, i + 1)) {
      const name = readName(text, i + 1)
      importing = name.value.toLowerCase() === 'import'
      out.push(text.slice(i, name.end))
      i = name.end
      continue
    }
    if (isNameStart(text, i)) {
      const name = readName(text, i)
      const lower = name.value.toLowerCase()
      if (text[name.end] !== '(') {
        out.push(text.slice(i, name.end))
        i = name.end
        continue
      }
      if (URL_FUNCTIONS.has(lower)) {
        const argument = readUrlArgument(text, name.end + 1)
        const head = text.slice(i, name.end)
        if (argument.value === null) out.push(`${head}(${argument.quote}${onBad}${argument.quote})`)
        else {
          const mapped = map(argument.value)
          out.push(mapped === null ? text.slice(i, argument.end) : `${head}(${argument.quote}${mapped}${argument.quote})`)
        }
        importing = false
        i = argument.end
        continue
      }
      functions.push(lower)
      out.push(text.slice(i, name.end + 1))
      i = name.end + 1
      continue
    }
    if (ch === '(') functions.push('')
    else if (ch === ')') functions.pop()
    else if (ch === ';' || ch === '{' || ch === '}') importing = false
    out.push(ch)
    i += 1
  }
  return out.join('')
}

/** Worth reading at all: a cheap test that keeps prose and plain rules off the tokenizer. */
export const mayNameCssAddress = (text: string): boolean => /url|src|image|@import|\/\*|\\/i.test(text)
