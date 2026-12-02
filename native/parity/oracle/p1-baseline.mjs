// Where Chrome puts a line of text in its line box — the oracle for
// app/p1_text_baseline.go (P1). Each case of parity/p1-baseline-cases.json is a
// div of size px at line-height lh px, two columns (x 60 and 620), 140 apart down
// page over the reference fixture (which loads Inter); the picture is written to
// parity/out/p1-baseline-chrome.png for p1_baseline_oracle_test.go to scan
// beside MyGo's own.
//
//   REF_PORT=5401 node native/parity/ref-serve.mjs &
//   Chrome --headless=new --remote-debugging-port=9341 --user-data-dir=/tmp/crn-ref-mygo-p1
//   node native/parity/oracle/p1-baseline.mjs [cdp] [page]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../../scripts/site-demo/cdp.mjs'

const cdp = Number(process.argv[2] ?? 9341)
const page = Number(process.argv[3] ?? 5401)
const cases = JSON.parse(readFileSync(fileURLToPath(new URL('../p1-baseline-cases.json', import.meta.url)), 'utf8'))
const out = fileURLToPath(new URL('../out/p1-baseline-chrome.png', import.meta.url))

const t = await tab(cdp)
await t.size(1180, 1560, { mobile: false, dsf: 1, scheme: 'light' })
await t.go(`http://127.0.0.1:${page}/`)
await sleep(7000)
const metrics = await t.value(`(() => {
  const cv = document.createElement('canvas').getContext('2d')
  return ${JSON.stringify(cases)}.map(({ size }) => {
    cv.font = '400 ' + size + 'px Inter'
    const m = cv.measureText('HHHHHHHH')
    return { size, ascent: m.fontBoundingBoxAscent, descent: m.fontBoundingBoxDescent, inkAscent: m.actualBoundingBoxAscent }
  })
})()`)
await t.value(`(() => {
  document.body.innerHTML = ''
  const wrap = document.createElement('div')
  wrap.style.cssText = 'position:fixed;left:0;top:0;width:1180px;height:1560px;background:#fff;z-index:99999'
  document.body.appendChild(wrap);
  const list = ${JSON.stringify(cases)};
  list.forEach(({ size, lh }, i) => {
    const d = document.createElement('div')
    d.style.cssText = 'position:absolute;left:' + (60 + (i % 2) * 560) + 'px;top:' + (40 + Math.floor(i / 2) * 140) + 'px;width:520px;font-family:Inter;font-weight:400;font-size:' + size + 'px;line-height:' + lh + 'px;color:#000'
    d.textContent = 'HHHHHHHH'
    wrap.appendChild(d)
  })
})()`)
await sleep(600)
await t.shot(out)
await t.close()
console.log(JSON.stringify(metrics))
process.exit(0)
