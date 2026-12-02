// The page-copy prototype, end to end, in a browser: the stage over the canvas,
// the renderer's own replica code drawing a recorded page into it, and a finger
// on that page producing the intents a Mac would receive.
//
//   cd native && go tool mygo build -platform web
//   node parity/preview.mjs &                      # 18680, the fake Mac
//   "Google Chrome" --headless=new --remote-debugging-port=9342 \
//     --user-data-dir=/tmp/crn-p2-replica about:blank &
//   node parity/p2-replica-check.mjs [cdp] [server]
//
// Prints one PASS/FAIL line per claim and exits non-zero on any failure. The
// recorded page is ref-fixture/p2-replica.json (native/replica/record.ts made it);
// the fixture feeds it straight in (?replicaFixture=1), because nothing on this
// machine answers the copy's socket yet.
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const cdp = Number(process.argv[2] ?? 9342)
const server = Number(process.argv[3] ?? 18680)
const t = await tab(cdp)
const fails = []
const check = (ok, what, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? '  — ' + detail : ''}`)
  if (!ok) fails.push(what)
}

await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
await t.go(`http://127.0.0.1:${server}/?machine=preview&replicaStage=1&replicaCard=rr-browser&replicaFixture=1`)

try {
  await t.until(`document.getElementById('p2-replica-stage')`, 'the stage', 60000)
  check(true, 'the stage sits over the canvas', await t.value(`JSON.stringify((({x,y,width,height}) => [Math.round(x),Math.round(y),Math.round(width),Math.round(height)])(document.getElementById('p2-replica-stage').getBoundingClientRect()))`))
} catch (e) {
  check(false, 'the stage sits over the canvas', e.message)
}
try {
  await t.until(`document.getElementById('p2-replica-stage')?.dataset.phase === 'native'`, 'the copy drawn', 40000)
} catch (e) {
  check(false, 'the copy is drawn from the recorded page', e.message)
}
const copy = JSON.parse(await t.value(`(() => {
  const s = document.getElementById('p2-replica-stage')
  const f = s.querySelector('iframe')
  const inner = f && f.contentDocument ? f.contentDocument.querySelector('iframe') : null
  const d = inner ? inner.contentDocument : null
  return JSON.stringify({ phase: s.dataset.phase || '', inner: !!inner, heading: d ? (d.querySelector('h1')?.textContent ?? '') : '', button: !!(d && d.querySelector('#tap')) })
})()`))
check(copy.phase === 'native' && copy.inner, 'rrweb rebuilt the page in its own frame', `phase ${copy.phase}`)
check(copy.heading === 'A native copy, over the canvas', 'the recorded page is what is on screen', JSON.stringify(copy.heading))

// A finger on the copy's button: the page hears it, and the copy says what the Mac should do.
const at = JSON.parse(await t.value(`(() => {
  const s = document.getElementById('p2-replica-stage')
  const inner = s.querySelector('iframe').contentDocument.querySelector('iframe')
  const d = inner.contentDocument
  window.__hit = []
  for (const k of ['pointerdown', 'mousedown', 'click']) d.addEventListener(k, (e) => window.__hit.push(k + ':' + ((e.target && e.target.id) || e.target.nodeName)), true)
  const b = d.querySelector('#tap').getBoundingClientRect()
  const r = s.getBoundingClientRect()
  const k = Math.min(r.width / 640, r.height / 420)
  return JSON.stringify([Math.round(r.x + (r.width - 640 * k) / 2 + (b.x + b.width / 2) * k), Math.round(r.y + (r.height - 420 * k) / 2 + (b.y + b.height / 2) * k)])
})()`))
await t.clickAt(at[0], at[1])
await sleep(1200)
const hits = JSON.parse(await t.value(`JSON.stringify(window.__hit)`))
check(hits.length > 0, 'the finger reaches the page itself', hits.join(' '))
const sent = JSON.parse(await t.value(`window.p2Replica.debug()`))
const intents = (sent.sent ?? []).filter((s) => s.includes('rintent'))
check(intents.some((s) => s.includes('"kind":"tap"')), 'the copy hands the tap to the Mac', intents.join(' | '))

await t.shot(new URL('./out/p2-replica.png', import.meta.url).pathname)
await t.close()
console.log(fails.length === 0 ? '\nPASSED' : `\nFAILED: ${fails.join(', ')}`)
process.exit(fails.length === 0 ? 0 : 1)
