import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PageRest, type RestPage } from '../src/main/page-rest'

// A PAGE NOBODY LOOKS AT IS ASKED FOR LESS MOTION (src/main/page-rest.ts). The TODO board's
// page, in a card with no viewer, held 6.4% of a core for 106 carets that blinked for nobody.

const REST = { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }
const MOVE = { features: [] }

interface FakePage extends RestPage {
  url: string
  closing: boolean
  /** What its Chrome took, in order. */
  readonly said: unknown[]
  /** The next tellings fail, as on a page whose connection is gone. */
  failing: boolean
  /** The next telling is not answered until `fail` is called, as when Chrome is slow to say no. */
  slow: boolean
  fail: () => void
}

function pageAt(url: string): FakePage {
  const page: FakePage = {
    url,
    closing: false,
    said: [],
    failing: false,
    slow: false,
    fail: () => undefined,
    cdp: {
      send: (method, params) => {
        if (method !== 'Emulation.setEmulatedMedia') return Promise.reject(new Error(`unexpected ${method}`))
        if (page.failing) return Promise.reject(new Error('CDP not connected'))
        if (page.slow) {
          page.slow = false
          return new Promise((_resolve, reject) => {
            page.fail = () => reject(new Error('CDP not connected'))
          })
        }
        page.said.push(params)
        return Promise.resolve({})
      }
    }
  }
  return page
}

const BOARD = 'http://127.0.0.1:4100/d/crew'
const SITE = 'https://example.com/'
const boardsRest = (): PageRest => new PageRest((url) => url.startsWith('http://127.0.0.1:4100/d/'))
/** Lets a failed telling be taken back. */
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('a page nobody looks at', () => {
  it('is told to reduce motion once, however often the card is asked about', () => {
    const rest = boardsRest()
    const board = pageAt(BOARD)
    rest.sync([board], false)
    rest.sync([board], false)
    rest.sync([board], false)
    expect(board.said).toEqual([REST])
  })

  it('moves again as soon as someone looks, and rests again when they have gone', () => {
    const rest = boardsRest()
    const board = pageAt(BOARD)
    rest.sync([board], false)
    rest.sync([board], true)
    rest.sync([board], true)
    expect(board.said).toEqual([REST, MOVE])
    rest.sync([board], false)
    expect(board.said).toEqual([REST, MOVE, REST])
  })

  it('is told nothing when it is not known to take the preference as rest, seen or not', () => {
    const rest = boardsRest()
    const site = pageAt(SITE)
    rest.sync([site], false)
    rest.sync([site], true)
    rest.sync([site], false)
    expect(site.said).toEqual([])
  })

  it('is judged page by page: the board beside another site in one card rests alone', () => {
    const rest = boardsRest()
    const board = pageAt(BOARD)
    const site = pageAt(SITE)
    rest.sync([board, site], false)
    expect(board.said).toEqual([REST])
    expect(site.said).toEqual([])
  })

  it('is never told while someone looks, not even for a moment', () => {
    const rest = boardsRest()
    const board = pageAt(BOARD)
    rest.sync([board], true)
    expect(board.said).toEqual([])
  })

  it('is told nothing once it is closing', () => {
    const rest = boardsRest()
    const board = pageAt(BOARD)
    board.closing = true
    rest.sync([board], false)
    expect(board.said).toEqual([])
  })
})

describe('a page at rest that goes somewhere else', () => {
  it('is told to move before it gets to a site that does not take the preference as rest', () => {
    const rest = boardsRest()
    const page = pageAt(BOARD)
    rest.sync([page], false)
    rest.goingTo(page, SITE)
    expect(page.said).toEqual([REST, MOVE])
    // The card's next asking finds the site there and has nothing more to say.
    page.url = SITE
    rest.sync([page], false)
    expect(page.said).toEqual([REST, MOVE])
  })

  it('stays at rest on its way to another page that takes it so', () => {
    const rest = boardsRest()
    const page = pageAt(BOARD)
    rest.sync([page], false)
    rest.goingTo(page, 'http://127.0.0.1:4100/d/other')
    expect(page.said).toEqual([REST])
  })

  it('is told nothing on its way when it was never at rest', () => {
    const rest = boardsRest()
    const page = pageAt(SITE)
    rest.sync([page], false)
    rest.goingTo(page, BOARD)
    rest.goingTo(page, SITE)
    expect(page.said).toEqual([])
  })

  it('comes to rest when it has arrived at a page that takes it so', () => {
    const rest = boardsRest()
    const page = pageAt(SITE)
    rest.sync([page], false)
    page.url = BOARD
    rest.sync([page], false)
    expect(page.said).toEqual([REST])
  })
})

describe('a telling that did not arrive', () => {
  it('is said again at the next asking: rest', async () => {
    const rest = boardsRest()
    const board = pageAt(BOARD)
    board.failing = true
    rest.sync([board], false)
    await settled()
    board.failing = false
    rest.sync([board], false)
    expect(board.said).toEqual([REST])
  })

  it('is said again at the next asking: moving again, for the person who came to look', async () => {
    const rest = boardsRest()
    const board = pageAt(BOARD)
    rest.sync([board], false)
    board.failing = true
    rest.sync([board], true)
    await settled()
    board.failing = false
    rest.sync([board], true)
    expect(board.said).toEqual([REST, MOVE])
  })

  it('does not undo a newer telling when it fails late', async () => {
    const rest = boardsRest()
    const board = pageAt(BOARD)
    // The first telling hangs. Someone looks and goes while it does, and the page is at rest by the third.
    board.slow = true
    rest.sync([board], false)
    rest.sync([board], true)
    rest.sync([board], false)
    expect(board.said).toEqual([MOVE, REST])
    board.fail()
    await settled()
    // The page is at rest, whatever became of the first telling: whoever looks next gets its motion back.
    rest.sync([board], true)
    expect(board.said).toEqual([MOVE, REST, MOVE])
  })
})

// The real-Chrome proof of these three is tests/headless-chrome.integration.test.ts ("tells a
// resting page to reduce motion…"), which CI does not run: here only that they are still wired.
describe('a card\'s Chrome', () => {
  const read = (file: string): string => readFileSync(fileURLToPath(new URL(`../src/main/${file}`, import.meta.url)), 'utf8')
  const chrome = read('headless-chrome.ts')

  it('asks at every tick of its poll, counting who takes its frames and who holds its viewport', () => {
    expect(chrome).toMatch(
      /this\.polling = true\s*\n\s*this\.rest\.sync\(this\.pages\.values\(\), this\.frameListeners\.size > 0 \|\| this\.viewportCoordinator\.state\.viewerCount > 0\)/
    )
  })

  it('tells a page on its way before the navigation goes out, and when another address commits in its main frame', () => {
    expect(chrome).toMatch(/this\.rest\.goingTo\(page, url\)\s*\n\s*const result = \(await page\.cdp\.send\('Page\.navigate', \{ url \}\)\)/)
    expect(chrome).toMatch(/if \(frame\?\.parentId\) return\s*\n\s*if \(frame\?\.url\) this\.rest\.goingTo\(page, frame\.url\)/)
  })

  it('rests on the TODO board\'s page alone', () => {
    expect(read('index.ts')).toMatch(/restsUnseen: \(url\) => boardApi\(url\) !== null,/)
  })
})

// The board's page is the one told so (src/main/index.ts · restsUnseen), and what it does with
// the preference is its own style sheet. An endless animation that the rule forgets draws every
// frame of a page nobody looks at again.
describe('the TODO board\'s page at rest', () => {
  const html = readFileSync(fileURLToPath(new URL('../note-site/page.html', import.meta.url)), 'utf8')
  const reduced = /@media \(prefers-reduced-motion:\s*reduce\)\{(.*)\}\s*$/m.exec(html)?.[1] ?? ''
  /** The selectors whose animation the reduced-motion rule ends. */
  const stopped = new Set(
    [...reduced.matchAll(/([^{}]+)\{[^{}]*animation:none[^{}]*\}/g)].flatMap((rule) => rule[1].split(',').map((selector) => selector.trim()))
  )
  /** The selectors given an endless animation anywhere else in the sheet. */
  const endless = html
    .split('\n')
    .filter((line) => !line.startsWith('@media'))
    .flatMap((line) => [...line.matchAll(/([^{}]+)\{[^{}]*animation:[^;}]*\binfinite\b[^{}]*\}/g)])
    .flatMap((rule) => rule[1].split(',').map((selector) => selector.trim()))

  it('has endless animations, and a rule that ends them for the asking', () => {
    expect(endless.length).toBeGreaterThan(0)
    expect(stopped.size).toBeGreaterThan(0)
  })

  it('ends every endless animation under prefers-reduced-motion', () => {
    expect(endless.filter((selector) => !stopped.has(selector))).toEqual([])
  })
})
