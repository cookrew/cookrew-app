import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { ASSETS } from '../registry/src/assets-bundle'
import { bundledAssets, shipped } from '../scripts/registry-assets.mjs'

/**
 * NEVER CALLED. A push to dev runs the tests related to what it changed, told by what a test imports
 * (`vitest related`), and this file reads its sources from disk. Naming the bundle's entry makes a
 * change to the registry, or to a module it also runs as code, pick this file; a page, a script of
 * a page or a module only served is still held on main alone. A declaration: the transform drops
 * an expression nobody uses, and its import with it.
 */
const entry = (): Promise<unknown> => import('../registry/src/main')
void entry

/**
 * cookrew.dev/app/note is served from the copy of note-site/page.html inside assets-bundle.ts, which
 * `npm run registry:assets` writes. A change to the page without it shipped to the app's own board
 * and not to the site (0.8.373).
 */
it('the site’s TODO page is note-site/page.html as it stands', () => {
  const source = readFileSync(new URL('../note-site/page.html', import.meta.url), 'utf8')
  expect(ASSETS['note-page.html'].body.includes(source.match(/\.titles\{[^}]*\}/)![0]), 'run npm run registry:assets').toBe(true)
  expect(ASSETS['note-page.html'].body.length, 'run npm run registry:assets').toBe(source.length)
})

/**
 * Every other asset the same. Three modules of the boards changed without it (0.8.393): tests read
 * the old ones, and the bundle's size was measured on them.
 * See postmortem/2026-12-27-registry-bundle-test-red-over-its-size.md
 */
it('every asset in the bundle is its source as it stands', () => {
  const stale = bundledAssets()
    .filter(({ name, body }) => ASSETS[name]?.body !== body)
    .map(({ name }) => name)
  expect(stale, 'run npm run registry:assets').toEqual([])
})

it('a module ships without its comments and blank lines, every token as it was written', () => {
  const source = [
    '// The head of the file.',
    '',
    '/**',
    ' * Says what the function does.',
    ' */',
    'export function words(name) { // trailing',
    '  const text = `first',
    '',
    '  // a template keeps its own text',
    '  /* all of it */ ${name /* cut */}`',
    '',
    "  const address = 'https://example.test/a' // a string is not a comment",
    '  const slashes = /\\/\\/x/ // nor is a pattern',
    '  return [text, address, slashes.source]',
    '}',
    ''
  ].join('\n')
  expect(shipped(source, 'words.mjs')).toBe(
    [
      'export function words(name) {',
      '  const text = `first',
      '',
      '  // a template keeps its own text',
      '  /* all of it */ ${name }`',
      "  const address = 'https://example.test/a'",
      '  const slashes = /\\/\\/x/',
      '  return [text, address, slashes.source]',
      '}',
      ''
    ].join('\n')
  )
})

it('what ships runs as its source did: a line that ended inside a comment still ends there', () => {
  const source = [
    '// The head of the file.',
    'const words = (name) => `first',
    '',
    '  // kept ${name}`',
    'const nothing = () => {',
    '  return /* a line ends',
    '  here */ 1',
    '}',
    'return [words("x"), nothing()]',
    ''
  ].join('\n')
  const cut = shipped(source, 'words.js')
  expect(cut).not.toContain('The head')
  expect(cut).not.toContain('a line ends')
  const answers = ['first\n\n  // kept x', undefined]
  expect(new Function(source)()).toEqual(answers)
  expect(new Function(cut)()).toEqual(answers)
})

it('a page and a font ship as they are', () => {
  expect(shipped('<!-- kept -->\n\n<p>a</p>\n', 'page.html')).toBe('<!-- kept -->\n\n<p>a</p>\n')
  const font = bundledAssets().find(({ name }) => name === 'nunito.woff2')
  expect(font?.encoding).toBe('base64')
  expect(Buffer.from(font?.body ?? '', 'base64').subarray(0, 4).toString('latin1')).toBe('wOF2')
})
