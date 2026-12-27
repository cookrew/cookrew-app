import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { ASSETS } from '../registry/src/assets-bundle'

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
