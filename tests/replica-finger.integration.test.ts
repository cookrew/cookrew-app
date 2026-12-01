// THE FINGER ON THE PHONE'S COPY, IN A REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// The card (ReplicaFrame over the picture, the console's own policy) mounts the
// recorded report page in the sandboxed host; a change after the snapshot adds
// a link and a text field, the way a page grows them. Real touches and real
// typing go into the copy two frames deep, and what the replica socket carries
// is exactly what the Mac would receive: rintent naming the RECORDED ids (read
// here from the recording itself, not from the phone's mirror), the typed value
// whole, Enter after it, action ids rising by one. The copy follows no link, an
// echo of the typed value sends nothing, and with nobody acting on the Mac the
// hint says the copy is read-only.
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome } from '../src/main/headless-chrome'
import { snapshotChunks } from '../src/shared/replica-wire'
import { REPLICA_HINT_TEXT } from '../src/renderer/src/replica/replica-acting'
import { launchBrowser, type Browser, type Tab, type Viewport } from './support/chrome-driver'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore plain JS: the console host's own header writer
import { consolePolicy } from '../scripts/console-host-files.mjs'

const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && findChrome() !== null
const PHONE: Viewport = { width: 390, height: 844, mobile: true }
const fixtures = path.join(__dirname, 'fixtures', 'replica')

interface SerialNode {
  readonly type: number
  readonly id: number
  readonly tagName?: string
  readonly attributes?: Record<string, string>
  readonly childNodes?: readonly SerialNode[]
}
interface Recorded {
  readonly type: number
  readonly timestamp: number
  readonly data: { readonly node?: SerialNode; readonly width?: number; readonly height?: number }
}

const recorded = JSON.parse(gunzipSync(readFileSync(path.join(fixtures, 'report-events.json.gz'))).toString('utf8')) as Recorded[]
const [meta, full] = recorded

/** The first recorded node that matches, from the Mac's own snapshot. */
function find(node: SerialNode, match: (node: SerialNode) => boolean): SerialNode | null {
  if (match(node)) return node
  for (const child of node.childNodes ?? []) {
    const found = find(child, match)
    if (found) return found
  }
  return null
}

const tree = full.data.node as SerialNode
const body = find(tree, (node) => node.tagName === 'body') as SerialNode
const theme = find(tree, (node) => node.attributes?.id === 'theme') as SerialNode

/** Ids the Mac's recorder would give nodes a page adds later: past any in the snapshot. */
const LINK = 900_001
const LINK_TEXT = 900_002
const FIELD = 900_003
const FIXED = 'position:fixed;left:24px;z-index:2147483647;display:block;font:20px/32px sans-serif;background:#ffe14d;padding:8px 12px'

/** rrweb's change adding the link and the field at the top of the body, as the recorder emits it. */
const growth = {
  type: 3,
  timestamp: Date.now(),
  data: {
    source: 0,
    texts: [],
    attributes: [],
    removes: [],
    adds: [
      {
        parentId: body.id,
        nextId: body.childNodes?.[0]?.id ?? null,
        node: { type: 2, id: LINK, tagName: 'a', attributes: { id: 'go', href: 'https://example.test/next', style: `${FIXED};top:140px` }, childNodes: [] }
      },
      { parentId: LINK, nextId: null, node: { type: 3, id: LINK_TEXT, textContent: 'Next page' } },
      {
        parentId: body.id,
        nextId: body.childNodes?.[0]?.id ?? null,
        node: { type: 2, id: FIELD, tagName: 'input', attributes: { id: 'q', type: 'text', style: `${FIXED};top:240px;width:240px` }, childNodes: [] }
      }
    ]
  }
}

const hello = { t: 'rhello', v: 1, gen: 1, title: 'report', vw: meta.data.width ?? 390, vh: meta.data.height ?? 844 }
const mut = (seq: number, ops: object[]): object => ({ t: 'rmut', gen: 1, seq, ops: JSON.stringify(ops) })
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe.skipIf(!enabled)("the finger on the phone's copy, in Chrome", () => {
  let server: Server
  let browser: Browser
  let origin: string

  beforeAll(async () => {
    const card = (await build({ entryPoints: ['tests/support/replica-frame-fixture.tsx'], bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' } })).outputFiles[0].contents
    const policy = consolePolicy({ api: 'https://api.cookrew.dev' }) as string
    server = createServer((request, response) => {
      if (request.url === '/card.js') return void response.writeHead(200, { 'content-type': 'text/javascript' }).end(card)
      const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0}#root{width:390px;height:700px;display:flex;flex-direction:column}.browser-body{flex:1;min-height:0}.browser-frame{position:relative;overflow:hidden}</style><main id="root"></main><script src="/card.js"></script>`
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy }).end(html)
    })
    await once(server.listen(0, '127.0.0.1'), 'listening')
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    browser = await launchBrowser()
  }, 60_000)

  afterAll(async () => {
    try {
      await browser?.close()
    } finally {
      server?.close()
    }
  })

  /** A finger's tap: down and up at the node's middle, as a phone's touch screen sends it. */
  const touch = async (tab: Tab, selector: string): Promise<void> => {
    const at = await tab.until<{ x: number; y: number }>(`card.point(${JSON.stringify(selector)})`, `${selector} on screen in the copy`)
    await tab.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] })
    await tab.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  const intents = (tab: Tab): Promise<object[]> => tab.evaluate('card.replica().sent.filter((m) => m.t === "rintent")')

  it('a tap, a link, typing and Enter reach the Mac as the exact rintent it acts on, by recorded id', async () => {
    expect(theme.tagName).toBe('button')
    const tab = await browser.open(PHONE)
    try {
      await tab.goto(`${origin}/card`)
      await tab.until('card.replica() !== undefined', 'the replica line dialed')
      await tab.evaluate('card.replica().open()')
      for (const message of [hello, ...snapshotChunks(1, JSON.stringify([meta, full]))]) await tab.evaluate(`card.replica().receive(${JSON.stringify(message)})`)
      await tab.until('card.face() === "native" && card.stageShown()', 'the report copy is drawn')
      await tab.evaluate(`card.replica().receive(${JSON.stringify(mut(1, [growth]))})`)
      await tab.until('card.text("#go") === "Next page" && card.value("#q") === ""', 'the link and the field added after the snapshot are drawn')

      // A button of the snapshot, then the link added after it: each a tap naming its recorded node.
      await touch(tab, '#theme')
      await tab.until('card.replica().sent.some((m) => m.kind === "tap")', 'the button tap was sent')
      await touch(tab, '#go')
      await tab.until(`card.replica().sent.some((m) => m.kind === "tap" && m.id === ${LINK})`, 'the link tap was sent')

      // The field: a tap, then typing as a phone keyboard commits text, then Enter at once.
      await touch(tab, '#q')
      await tab.until(`card.replica().sent.some((m) => m.kind === "tap" && m.id === ${FIELD})`, 'the field tap was sent')
      await tab.cdp.send('Input.insertText', { text: 'hello' })
      await tab.cdp.send('Input.insertText', { text: ' world' })
      await tab.key('Enter')
      await tab.until('card.replica().sent.some((m) => m.kind === "key")', 'Enter was sent')
      await sleep(400)

      const sent = await intents(tab)
      // Chrome focuses what a finger presses, before its tap; typing goes whole, Enter after the final value.
      const intent = (aid: number, kind: string, id: number, value?: string): object => ({ t: 'rintent', gen: 1, aid, kind, id, ...(value === undefined ? {} : { value }) })
      expect(sent).toEqual([
        intent(1, 'focus', theme.id),
        intent(2, 'tap', theme.id),
        intent(3, 'focus', LINK),
        intent(4, 'tap', LINK),
        intent(5, 'focus', FIELD),
        intent(6, 'tap', FIELD),
        intent(7, 'input', FIELD, 'hello'),
        intent(8, 'input', FIELD, 'hello world'),
        intent(9, 'key', FIELD, 'Enter')
      ])

      // The copy followed no link and kept the typed text; the Mac's echo of it sends nothing back.
      expect(await tab.evaluate('card.text("#go")')).toBe('Next page')
      expect(await tab.evaluate('card.value("#q")')).toBe('hello world')
      const echo = { type: 3, timestamp: Date.now(), data: { source: 5, id: FIELD, text: 'hello world', isChecked: false } }
      await tab.evaluate(`card.replica().receive(${JSON.stringify(mut(2, [echo]))})`)
      await sleep(400)
      expect(await intents(tab)).toHaveLength(sent.length)
      expect(await tab.evaluate('card.value("#q")')).toBe('hello world')
      // No socket message was ever anything but an intent (no scroll moved), beside the one
      // rnative that said the copy was drawn: the Mac gets these and nothing else.
      expect(await tab.evaluate('card.replica().sent.filter((m) => m.t !== "rintent")')).toEqual([{ t: 'rnative', gen: 1 }])
      expect(await tab.evaluate('card.replica().sent.length')).toBe(sent.length + 1)
      const thrown = tab.problems.filter((problem) => (problem.kind === 'exception' || problem.kind === 'rejection') && /replica|rrweb|Replayer/i.test(problem.text))
      expect(thrown).toEqual([])
    } finally {
      await tab.close()
    }
  }, 90_000)

  it('with nobody acting on the Mac, a tap says the copy is read-only', async () => {
    const tab = await browser.open(PHONE)
    try {
      await tab.goto(`${origin}/card`)
      await tab.until('card.replica() !== undefined', 'the replica line dialed')
      await tab.evaluate('card.replica().open()')
      for (const message of [hello, ...snapshotChunks(1, JSON.stringify([meta, full]))]) await tab.evaluate(`card.replica().receive(${JSON.stringify(message)})`)
      await tab.until('card.face() === "native" && card.stageShown()', 'the report copy is drawn')
      expect(await tab.evaluate('card.hint()')).toBeNull()
      await touch(tab, '#theme')
      const said = await tab.until<string>('card.hint()', 'the read-only hint', 5000)
      expect(said).toBe(REPLICA_HINT_TEXT.readonly)
    } finally {
      await tab.close()
    }
  }, 60_000)
})
