// THE FACES A PAGE NAMES ARE FACES IT SHIPS (2026-12-04). A guest on
// console.cookrew.dev in Linux Chrome asked "is this font wrong?": every name,
// heading and line was in a Times-like fallback, the mono labels fine. The
// names' face (--font-serif) was Iowan Old Style, Palatino, Songti, Georgia:
// fonts a Mac has and a stock Linux does not, with nothing shipped before the
// generic `serif`. Mono was right because JetBrains Mono is ours.
//
// So: every face token the app and the console draw text in, every fallback
// written after one, and every skin's face, names a family with an @font-face
// in styles.css before its first generic family; and every @font-face is a
// woff2 that is really there.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { skinCss, skinSwatch } from '../src/renderer/src/skins/skin-look'
import { SKIN_IDS, type SkinId } from '../src/shared/skins'

const RENDERER = path.join(__dirname, '..', 'src', 'renderer', 'src')
const STYLES = path.join(RENDERER, 'styles.css')
const bare = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** The generic families every browser answers: the stack stops at the first one. */
const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'emoji', 'math', 'fangsong', 'inherit', 'initial', 'unset'])
/** Safari's own generics: Chrome knows none of them, so a stack goes on past them there. */
const PLATFORM_GENERIC = new Set(['ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded'])

const unquote = (name: string): string => name.trim().replace(/^['"]|['"]$/g, '')

/** A font stack's families in order. */
const families = (stack: string): string[] => stack.split(',').map(unquote).filter((name) => name.length > 0)

interface FontFace {
  readonly family: string
  readonly src: string
}

const fontFaces = (css: string): FontFace[] =>
  [...bare(css).matchAll(/@font-face\s*{([^}]*)}/g)].map(([, body]) => ({
    family: unquote(/font-family:\s*([^;]+);/.exec(body)?.[1] ?? ''),
    src: /src:\s*url\(['"]?([^'")]+)['"]?\)/.exec(body)?.[1] ?? ''
  }))

const SHIPPED = new Set(fontFaces(readFileSync(STYLES, 'utf8')).map((face) => face.family))

/** Why a stack fails: null when a shipped family comes before its first generic (or it names only generics). */
function unshipped(stack: string): string | null {
  const names = families(stack)
  for (const name of names) {
    if (SHIPPED.has(name)) return null
    if (GENERIC.has(name)) break
  }
  // Only generics (`system-ui, sans-serif`) is the platform's own face, asked for as such.
  if (names.every((name) => GENERIC.has(name) || PLATFORM_GENERIC.has(name))) return null
  return `${stack.trim()} names no face shipped in styles.css (${[...SHIPPED].join(', ')}) before its generic`
}

const cssFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return cssFiles(full)
    return name.endsWith('.css') ? [full] : []
  })

/** The face tokens: the custom properties text is set in (--font-serif, --sumi-serif, --zv-serif, --fv-mono…). */
const FACE_TOKEN = /^--(?:font-[a-z]+|[a-z]+-(?:serif|mono|sans))$/

/** A stack the page may draw in: a face token's value, or what is written after a face token in var(). */
function stacksIn(css: string): string[] {
  const text = bare(css)
  const stacks: string[] = []
  for (const [, name, value] of text.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+);/g)) {
    // A token that is only another token (`var(--font-serif)`) answers through that one.
    if (FACE_TOKEN.test(name) && !/^var\([^,()]+\)$/.test(value.trim())) stacks.push(value.replace(/^var\(--[a-z0-9-]+,\s*/, '').replace(/\)$/, ''))
  }
  // var(--sumi-serif, 'Iowan Old Style', Palatino, Georgia, serif): the fallback is a stack of its own.
  for (const [, name, fallback] of text.matchAll(/var\((--[a-z0-9-]+),\s*([^()]+?)\)/g)) {
    if (FACE_TOKEN.test(name) && !fallback.trim().startsWith('var(')) stacks.push(fallback)
  }
  return stacks
}

describe('the faces the app and the console ship', () => {
  const faces = fontFaces(readFileSync(STYLES, 'utf8'))

  it('are woff2 files on this origin, each one there', () => {
    expect(faces.length).toBeGreaterThanOrEqual(6)
    for (const face of faces) {
      expect(face.src, face.family).toMatch(/^\.\/fonts\/[a-z0-9-]+\.woff2$/)
      const file = path.join(RENDERER, face.src)
      expect(existsSync(file), face.src).toBe(true)
      expect(readFileSync(file).subarray(0, 4).toString('latin1'), face.src).toBe('wOF2')
    }
  })

  it('travel with their licence notice', () => {
    const notice = readFileSync(path.join(RENDERER, 'fonts', 'OFL.txt'), 'utf8')
    for (const family of SHIPPED) expect(notice, family).toContain(`${family} — Copyright`)
  })

  it('are in the console’s first styles: its entry imports the sheet that declares them', () => {
    expect(readFileSync(path.join(RENDERER, 'console-main.tsx'), 'utf8')).toMatch(/^import '\.\/styles\.css'$/m)
  })

  it('the fallback for names claims only its own characters, so a Mac never fetches it at boot', () => {
    // perf remote-open (0.7.7 gate): with no unicode-range Chrome fetched Literata to look for any
    // character Iowan or Georgia lacks, and the boot made one more request.
    const body = /@font-face\s*{([^}]*font-family:\s*'Literata'[^}]*)}/.exec(bare(readFileSync(STYLES, 'utf8')))?.[1] ?? ''
    expect(body).toMatch(/unicode-range:\s*U\+0020-007E/)
    expect(body).not.toMatch(/U\+0000-|U\+4E00|U\+3000/)
  })

  it('include a face for names, where a Mac’s Iowan is missing', () => {
    expect(SHIPPED.has('Literata')).toBe(true)
  })
})

describe('every face token names a shipped face before its generic', () => {
  it('in every stylesheet of the renderer', () => {
    const failures = cssFiles(RENDERER).flatMap((file) =>
      stacksIn(readFileSync(file, 'utf8')).flatMap((stack) => {
        const why = unshipped(stack)
        return why === null ? [] : [`${path.relative(RENDERER, file)}: ${why}`]
      })
    )
    expect(failures).toEqual([])
  })

  it('the ink theme’s names: a Mac keeps Iowan first, Linux gets Literata, not Songti’s CJK stand-in', () => {
    const ink = bare(readFileSync(path.join(RENDERER, 'zoom', 'ink-theme.css'), 'utf8'))
    const stack = families(/--font-serif:\s*([^;]+);/.exec(ink)?.[1] ?? '')
    expect(stack[0]).toBe('Iowan Old Style')
    expect(stack.indexOf('Literata')).toBeGreaterThan(0)
    expect(stack.indexOf('Literata')).toBeLessThan(stack.indexOf('Songti SC'))
  })

  it('in every skin’s face, and the picker’s swatches', () => {
    const drawn = SKIN_IDS.filter((id): id is Exclude<SkinId, 'ink' | 'root'> => id !== 'ink' && id !== 'root')
    const failures: string[] = []
    for (const id of drawn) {
      for (const [, , value] of skinCss(id).matchAll(/(--font-(?:serif|body)):\s*([^;]+);/g)) {
        const why = unshipped(value)
        if (why !== null) failures.push(`${id}: ${why}`)
      }
    }
    for (const id of SKIN_IDS) {
      for (const night of [false, true]) {
        const why = unshipped(skinSwatch(id, night).display)
        if (why !== null) failures.push(`${id} swatch${night ? ' (night)' : ''}: ${why}`)
      }
    }
    expect(failures).toEqual([])
  })

  it('the check itself: a Mac-only stack fails, a shipped face before the generic passes', () => {
    expect(unshipped("'Iowan Old Style', Palatino, Georgia, serif")).not.toBeNull()
    expect(unshipped("'Iowan Old Style', Literata, serif")).toBeNull()
    expect(unshipped("Georgia, serif, Literata")).not.toBeNull()
    expect(unshipped('system-ui, sans-serif')).toBeNull()
    expect(unshipped('ui-monospace, Menlo, monospace')).not.toBeNull()
    expect(unshipped("ui-monospace, Menlo, 'JetBrains Mono', monospace")).toBeNull()
    expect(stacksIn(":root { --font-serif: Georgia, serif; } .x { font: 600 14px var(--sumi-serif, Palatino, serif); } .y { --fv-serif: var(--sumi-serif); }")).toEqual(['Georgia, serif', 'Palatino, serif'])
  })
})
