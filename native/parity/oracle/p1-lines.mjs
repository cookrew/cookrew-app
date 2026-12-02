// One 12px / 16.8 paragraph wrapped over ten lines on the reference fixture, for
// app/p1_baseline_oracle_test.go · TestP1LinesProbe (P1_LINES=1). The rows it
// makes show MyGo advancing 16.8 a line as Chrome does — they differ only in
// which line takes the 0.8, and the last line lands on the same row — so
// FixedLineHeight must not be rounded to 17 (P1).
//
//   REF_PORT=5401 node native/parity/ref-serve.mjs &
//   Chrome --headless=new --remote-debugging-port=9341 --user-data-dir=/tmp/crn-ref-mygo-p1
//   node native/parity/oracle/p1-lines.mjs      → parity/out/p1-lines-chrome.png
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../../scripts/site-demo/cdp.mjs'

const cdp = Number(process.argv[2] ?? 9341)
const page = Number(process.argv[3] ?? 5401)
const out = fileURLToPath(new URL('../out/p1-lines-chrome.png', import.meta.url))

const t = await tab(cdp)
await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
await t.go(`http://127.0.0.1:${page}/`)
await sleep(7000)
await t.value(`(() => {
  document.body.innerHTML = ''
  const w = document.createElement('div')
  w.style.cssText = 'position:fixed;left:0;top:0;width:1180px;height:760px;background:#fff;z-index:99999'
  document.body.appendChild(w);
  const d = document.createElement('div')
  d.style.cssText = 'position:absolute;left:60px;top:40px;width:60px;font-family:Inter;font-weight:400;font-size:12px;line-height:16.8px;color:#000'
  d.textContent = 'HHHH HHHH HHHH HHHH HHHH HHHH HHHH HHHH HHHH HHHH'
  w.appendChild(d)
})()`)
await sleep(500)
await t.shot(out)
await t.close()
process.exit(0)
