// Real renderer, isolated fixture: Paper -> POI -> LIVE -> scheme flip -> Paper.
// Use the ref-p3.mjs server/Chrome recipe: REF=<fixture port> CDP=<Chrome port> node native/parity/ref-poi.mjs
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { sleep, tab } from '../../scripts/site-demo/cdp.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const out = new URL('./out/', import.meta.url)
const ref = Number(process.env.REF ?? 5403)
const cdp = Number(process.env.CDP ?? 9343)
const t = await tab(cdp)
const light = { dsf: 1, scheme: 'light' }
const dark = { dsf: 1, scheme: 'dark' }
const paper = "getComputedStyle(document.body).getPropertyValue('--sumi-paper').trim()"
const colour = (selector) => `getComputedStyle(document.querySelector(${JSON.stringify(selector)})).backgroundColor`
const picker = (id) => `[role=radio][data-skin=${id}]`
const swatch = `${picker('poi')} .skin-swatch`
const viewport = '.popout-terminal .xterm-viewport'
const navy = 'rgb(12, 26, 61)'
const wait = (expression, label) => t.until(expression, label, 30000)
const visible = (selector) => wait(`[...document.querySelectorAll(${JSON.stringify(selector)})].some(el => el.getClientRects().length)`, selector)
const click = async (selector, text) => {
  await visible(selector)
  await t.click(selector, text)
}
const shot = (name) => t.shot(fileURLToPath(new URL(`poi-${name}.png`, out)))
const openPicker = async () => {
  await click('.cr-more-btn')
  await click('.cr-more-item', 'Skin:')
  await visible('.skin-sheet')
}

try {
  mkdirSync(out, { recursive: true })
  await t.size(1180, 760, light)
  await t.go(`http://127.0.0.1:${ref}/`)
  await click('button[aria-label="devices"]')
  await openPicker()
  assert.equal(await t.value(`document.querySelector('${picker('ink')}').getAttribute('aria-checked')`), 'true')
  await click(picker('poi'))
  await wait(`${paper} === '#d4ccb8'`, 'classic beige paper')
  await click('.skin-sheet .gs-x')
  await click('button[aria-label="agents"]')
  await wait(`[...document.querySelectorAll('.zv-av')].some(el => el.getAttribute('aria-label')?.includes('Reviewer'))`, 'Reviewer')
  await sleep(550) // Let the agents stop settle before hitting a moving avatar.
  await click('.zv-av', 'Reviewer')
  await click('button[aria-label="Open Reviewer in full"]')
  for (let n = 0; n < 3 && !await t.value(`!!document.querySelector('.cr-look-toggle.look-live')`); n++) {
    const label = await t.value(`document.querySelector('.cr-look-toggle')?.getAttribute('aria-label')`)
    await click('.cr-look-toggle')
    await wait(`document.querySelector('.cr-look-toggle')?.getAttribute('aria-label') !== ${JSON.stringify(label)}`, 'next full-view mode')
  }
  await visible(viewport)
  assert.equal(await t.value(colour(viewport)), navy)
  await click('.popout-terminal')
  await t.send('Input.insertText', { text: 'help' })
  await t.key('Enter')
  await sleep(550) // Let xterm flush its canvas and the synthetic shell's reply.
  await shot('live-light')

  // The fixture boots as desktop. Exercise the same browser-following mode as a paired page.
  await t.value(`(async () => (await import(${JSON.stringify(`/@fs${repo}src/renderer/src/color-scheme.ts`)})).applyColorScheme(true))()`)
  await t.size(1180, 760, dark)
  await wait(`${paper} === '#050505'`, 'dark monitor paper')
  assert.equal(await t.value(colour(viewport)), navy)
  await shot('live-dark')
  await click('button[aria-label="Back to agents"]')
  await wait(`!document.querySelector('.zv-fullview.agent')`, 'back from the terminal')
  await click('button[aria-label="devices"]')
  await openPicker()
  assert.equal(await t.value(colour(swatch)), 'rgb(5, 5, 5)')
  await t.size(1180, 760, light)
  await wait(`${colour(swatch)} === 'rgb(212, 204, 184)'`, 'open swatch follows the light scheme')
  await shot('picker-light')
  await click(picker('ink'))
  await wait(`!document.documentElement.dataset.theme && !document.querySelector('#cr-skin')`, 'Paper restored')
  assert.equal(t.errors.length, 0)
  process.stdout.write('POI: picker, navy LIVE viewport, live scheme flip, Paper restored\n')
} finally {
  await t.close()
}
