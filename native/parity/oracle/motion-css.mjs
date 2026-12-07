// The renderer's CSS motion as Chrome plays it, for native/app/zoom's M15
// test. The rules are read out of the stylesheets (zoom.css,
// workspace-wall.css) as written, put on a page in a headless Chrome of its
// own, and every animation is held at the asked time: what it shows then is
// the answer. stdin: one JSON case per line {fn: 'css', args: {name, ms}};
// stdout: one JSON answer per line {opacity, angle, scale, tx, ty}.
//
//   names: blink lap beads watch halo card wallMove wallFade
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../../scripts/site-demo/cdp.mjs'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const zoomCss = readFileSync(`${repo}src/renderer/src/zoom/zoom.css`, 'utf8')
const wallCss = readFileSync(`${repo}src/renderer/src/workspace-wall.css`, 'utf8')

/** The block a selector opens, as written. */
const block = (css, selector) => {
  const at = css.indexOf(selector + ' {')
  if (at < 0) throw new Error('no rule ' + selector)
  return css.slice(at + selector.length + 2, css.indexOf('\n}', at))
}
/** A declaration's value in a block, its lines joined. */
const decl = (body, prop) => {
  const m = body.match(new RegExp(`(?:^|\\n)\\s*${prop}:([^;]*);`))
  if (!m) throw new Error('no ' + prop)
  return m[1].replace(/\s+/g, ' ').trim()
}
const keyframes = (name) => {
  const at = zoomCss.indexOf(`@keyframes ${name} {`)
  if (at < 0) throw new Error('no keyframes ' + name)
  let depth = 0
  for (let i = zoomCss.indexOf('{', at); i < zoomCss.length; i++) {
    if (zoomCss[i] === '{') depth++
    if (zoomCss[i] === '}' && --depth === 0) return zoomCss.slice(at, i + 1)
  }
  throw new Error('open keyframes ' + name)
}

const anim = {
  blink: decl(block(zoomCss, '.ink-avatar.waiting :is(.ink-zhu, .ink-glyph)'), 'animation'),
  lap: decl(block(zoomCss, '.ink-avatar .ink-lap'), 'animation'),
  beads: decl(block(zoomCss, '.ink-avatar .ink-beads'), 'animation'),
  watch: decl(block(zoomCss, '.ink-avatar .ink-watch circle'), 'animation'),
  halo: decl(block(zoomCss, '.zv-dot::after'), 'animation'),
  card: decl(block(zoomCss, '.zv-shelf-card'), 'animation')
}
const wallTransition = decl(block(wallCss, '.cr-wsw-screen'), 'transition')
const frames = ['ink-blink', 'ink-lap', 'ink-watch', 'zv-halo', 'zv-shelf-card-in'].map(keyframes).join('\n')

const html = `<style>${frames}
.a { position: absolute; left: 0; top: 0; width: 10px; height: 10px; }
.card { transform-origin: top center; transform: scale(var(--zv-card-s, 1)); }
.screen { transition: ${wallTransition}; transform: translateX(0px); opacity: 1; }
</style>
${Object.entries(anim).map(([k, v]) => `<div class="a ${k === 'card' ? 'card' : ''}" id="${k}" style="animation: ${v}"></div>`).join('\n')}
<div class="a screen" id="wall"></div>`

const chromes = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium']
const bin = chromes.find((p) => existsSync(p))
if (!bin) throw new Error('no Chrome')
const profile = mkdtempSync(join(tmpdir(), 'm15-css-'))
// THE PORT IS CHROME'S PICK, NEVER A FIXED ONE (2026-12-07). At a fixed 9419
// two gates running this test at once (two lanes on one Mac) meant the second
// Chrome could not bind, and its oracle read the FIRST run's page: wallFade
// answered opacity 0 at 66 ms, red every time while the other run held the
// port, green alone. Port 0 lets Chrome take a free one, and Chrome writes it to
// DevToolsActivePort in this run's own profile.
const chrome = spawn(bin, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' })
const activePort = join(profile, 'DevToolsActivePort')
let closed = false
const done = async () => {
  if (closed) return
  closed = true
  const gone = new Promise((r) => (chrome.exitCode !== null ? r() : chrome.once('exit', r)))
  chrome.kill()
  await Promise.race([gone, sleep(3000)])
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  } catch {
    // Chrome's last writes: the profile is in the temp dir either way.
  }
}
process.on('exit', () => chrome.kill())
// A deadline, not a count of tries: on a Mac at load ~50 a fresh Chrome took
// more than 15 s to start listening (gate, 2026-12-07), which a count of 60
// quarter-seconds called a failure.
const CHROME_START_MS = 60_000
const startBy = Date.now() + CHROME_START_MS
let t
for (;;) {
  try {
    // Absent until Chrome is listening; its first line is the port.
    const port = Number(readFileSync(activePort, 'utf8').split('\n')[0])
    if (!Number.isInteger(port) || port <= 0) throw new Error('DevToolsActivePort not written yet')
    t = await tab(port)
    break
  } catch (e) {
    if (Date.now() > startBy) throw e
    await sleep(250)
  }
}
await t.value(`document.body.innerHTML = ${JSON.stringify(html)}; true`)
// A screen's own style must be drawn once before its change (a transition
// needs a before), and a transition asked past its end is gone for good: each
// wall sample starts a fresh screen.
const frame = (fn) => `new Promise((done) => requestAnimationFrame(() => { ${fn}; done(true) }))`
const wallAgain = async () => {
  await t.value(`(() => {
    document.querySelectorAll('.screen').forEach((e) => e.remove())
    const w = document.createElement('div')
    w.className = 'a screen'
    w.id = 'wall'
    document.body.append(w)
    return true
  })()`)
  await t.value(frame('0'))
  const started = await t.value(`new Promise((done) => requestAnimationFrame(() => {
    const w = document.getElementById('wall')
    w.style.transform = 'translateX(1000px)'
    w.style.opacity = '0'
    done(w.getAnimations().map((a) => a.transitionProperty))
  }))`)
  if (started.length !== 2) throw new Error('the wall screen does not transition: ' + JSON.stringify(started))
}
await wallAgain()
await t.value(`document.getAnimations().forEach((a) => a.pause()); true`)

const read = (name, ms) => `(() => {
  const el = document.getElementById(${JSON.stringify(name === 'wallMove' || name === 'wallFade' ? 'wall' : name)})
  for (const a of el.getAnimations()) a.currentTime = ${ms}
  const cs = getComputedStyle(el)
  const m = cs.transform === 'none' ? [1, 0, 0, 1, 0, 0] : cs.transform.slice(cs.transform.indexOf('(') + 1, -1).split(',').map(Number)
  const deg = (Math.atan2(m[1], m[0]) * 180) / Math.PI
  // A screen's move is its translateX: read through the scale field for that name alone.
  const scale = ${JSON.stringify(name)} === 'wallMove' ? m[4] : Math.hypot(m[0], m[1])
  return { opacity: Number(cs.opacity), angle: (deg + 360) % 360, scale, tx: m[4], ty: m[5] }
})()`

const out = []
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const { args } = JSON.parse(line)
  if (args.name === 'wallMove' || args.name === 'wallFade') {
    await wallAgain()
    await t.value(`document.getAnimations().forEach((a) => a.pause()); true`)
  }
  out.push(JSON.stringify(await t.value(read(args.name, args.ms))))
}
process.stdout.write(out.join('\n') + '\n')
await t.close?.()
await done()
process.exit(0)
