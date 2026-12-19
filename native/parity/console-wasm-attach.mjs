// A dropped and a pasted screenshot leave the Wasm page as their bytes (owner 12-03: the console
// sent MyGo's /mygo-drop/<n>/<name> path instead). Against parity/preview.mjs's fake Mac, which keeps
// what POST /api/attachments was given and lists it at GET /__attachments:
//
//   (cd native && go tool mygo build -platform web && node parity/preview.mjs) &
//   node native/parity/console-wasm-attach.mjs <cdp port> [shots dir]
//
// Drops a PNG on the prompt box, pastes one into it, picks one with the paperclip, and drops one on
// an agent in full; one line per claim, exits non-zero on any failure.
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'
import { createHash } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [cdpArg, shotsArg] = process.argv.slice(2)
const shots = shotsArg ?? tmpdir()

const t = await tab(Number(cdpArg ?? 9334))
const logs = []
t.on('Runtime.consoleAPICalled', (p) => logs.push(p.args.map((a) => a.value ?? a.description).join(' ')))
const posts = []
t.on('Network.requestWillBeSent', (p) => { if (p.request.method === 'POST') posts.push(p.request.url.replace('http://127.0.0.1:18680', '') + ' ' + JSON.stringify((p.request.postData ?? '').slice(0, 160))) })
// Only what this run saved: the preview keeps every earlier run's too.
const earlier = (await (await fetch('http://127.0.0.1:18680/__attachments')).json()).length
const got = async () => (await (await fetch('http://127.0.0.1:18680/__attachments')).json()).slice(earlier)
// A real 1×1 PNG, so a picture fit can decode it.
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f0005050201a7e0a4a20000000049454e44ae426082', 'hex')
const sha = createHash('sha256').update(png).digest('hex')
const fileJs = (name) => `new File([new Uint8Array(${JSON.stringify([...png])})], ${JSON.stringify(name)}, { type: 'image/png' })`
const drop = (x, y, name) => t.value(`(() => {
  const c = document.querySelector('.mygo-window canvas'); const dt = new DataTransfer(); dt.items.add(${fileJs(name)})
  for (const type of ['dragenter', 'dragover', 'drop']) c.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y} }))
  return true })()`)
const out = []
const check = (ok, what, detail) => { out.push(`${ok ? 'PASS' : 'FAIL'}  ${what}  — ${detail}`) }
const waitFor = async (n) => { for (let i = 0; i < 40; i++) { const a = await got(); if (a.length >= n) return a; await sleep(250) } return got() }
try {
  await t.size(1180, 760, { dsf: 1 })
  await t.go('http://127.0.0.1:18680/?machine=preview')
  await t.until(`document.querySelector('.mygo-window canvas')`, 'the app', 60000)
  await sleep(6000)

  // 1. a screenshot dropped on the prompt box
  await drop(600, 723, 'Screenshot drop-box.png')
  let a = await waitFor(1)
  check(a.length >= 1 && a[0].sha256 === sha, 'a file dropped on the prompt box is sent as its bytes', JSON.stringify(a[0] ?? null))
  await sleep(500)
  await t.shot(join(shots, 'attach-e2e-1-box-drop.png'))

  // 2. a screenshot pasted into the focused prompt
  await t.clickAt(600, 723)
  await sleep(600)
  const target = await t.value(`(() => { const el = document.activeElement; const dt = new DataTransfer(); dt.items.add(${fileJs('image.png')})
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return el.tagName })()`)
  a = await waitFor(2)
  check(a.length >= 2 && a[1].sha256 === sha && /^pasted|\.png$/.test(a[1].name), 'a screenshot pasted into the prompt is sent as its bytes', `focus ${target}; ` + JSON.stringify(a[1] ?? null))
  await sleep(500)
  await t.shot(join(shots, 'attach-e2e-2-paste.png'))

  // 2b. the paperclip: the browser's own picker (intercepted: no dialog), a file chosen in it
  const picked = join(tmpdir(), `crn-attach-${process.pid}.png`)
  writeFileSync(picked, png)
  await t.send('Page.setInterceptFileChooserDialog', { enabled: true })
  let chooser = null
  t.on('Page.fileChooserOpened', async (p) => {
    chooser = p
    await t.send('DOM.setFileInputFiles', { files: [picked], backendNodeId: p.backendNodeId }).catch((e) => { chooser = { error: e.message } })
  })
  await t.clickAt(Number(process.env.CLIP_X ?? 975), Number(process.env.CLIP_Y ?? 723))
  a = await waitFor(3)
  rmSync(picked, { force: true })
  check(a.length >= 3 && a[2].sha256 === sha, 'the paperclip opens the browser’s picker and sends the chosen file’s bytes', `chooser ${JSON.stringify(chooser && { mode: chooser.mode, error: chooser.error })}; ` + JSON.stringify(a[2] ?? null))
  await sleep(500)
  await t.shot(join(shots, 'attach-e2e-2b-paperclip.png'))

  // 3. a screenshot dropped on an agent in full
  await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await t.clickAt(160, 167) // Reviewer on the bench
  await sleep(2500)
  await t.shot(join(shots, 'attach-e2e-3-full-before.png'))
  const before = posts.length
  await drop(760, 400, 'Screenshot full.png')
  a = await waitFor(4)
  await sleep(1500)
  const typed = posts.slice(before).filter((p) => !p.startsWith('/api/attachments'))
  check(a.length >= 4 && a[3].sha256 === sha, 'a file dropped on an agent in full is sent as its bytes', JSON.stringify(a[3] ?? null))
  check(!posts.some((p) => p.includes('mygo-drop')), 'no /mygo-drop path leaves the page', typed.join(' | ').slice(0, 300) || 'no other posts')
  await t.shot(join(shots, 'attach-e2e-3-full-drop.png'))
} catch (e) {
  check(false, 'the run', e.message)
} finally {
  console.log(out.join('\n'))
  console.log('posts:', posts.slice(0, 12).join('\n  '))
  console.log('panics:', logs.filter((l) => /panic|fatal/.test(l)).slice(0, 3).join(' | ') || 'none', '| errors:', t.errors.join(' | ').slice(0, 300) || 'none')
  await t.close().catch(() => {})
  process.exit(out.some((l) => l.startsWith('FAIL')) || out.length === 0 ? 1 : 0)
}
