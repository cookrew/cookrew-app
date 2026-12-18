// Render the 1200×630 gulpill share image from the supplied brand lockup.
// Usage: node scripts/site-og.mjs [cdpPort]

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { keychainArgs } from '../src/main/chrome-keychain.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const logo = readFileSync(path.join(root, 'registry', 'assets', 'brand', 'logo.svg'), 'utf8')
const dir = mkdtempSync(path.join(tmpdir(), 'gulpill-og-'))
const html = `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;width:1200px;height:630px;background:#FFF9F1;color:#322E5B;display:grid;grid-template-columns:440px 1fr;gap:34px;align-items:center;padding:32px 44px;font-family:system-ui,sans-serif;border-bottom:10px solid #786EF5}
.mark svg{display:block;width:100%;height:auto}h1{font-size:57px;line-height:1.15;letter-spacing:-.04em;margin:0 0 22px}em{font-style:normal;color:#493DA8}p{font-size:29px;color:#655F7D;font-weight:600;margin:0}.dot{color:#FF8564}
</style><body><div class="mark">${logo}</div><div><h1>Jot it down together.<br>Agents <em>take it on.</em></h1><p><span class="dot">●</span> A workspace for people and AI agents.</p></div></body>`
const file = path.join(dir, 'og.html')
writeFileSync(file, html)
const png = path.join(dir, 'og.png')
const port = process.argv[2]
if (port) {
  const { connectPage } = await import(path.join(root, 'scripts', 'perf-dom-probe.mjs'))
  const page = await connectPage(Number(port))
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 630, deviceScaleFactor: 1, mobile: false })
  await page.send('Page.navigate', { url: `file://${file}` })
  await new Promise((r) => setTimeout(r, 2500))
  const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1200, height: 630, scale: 1 } })
  writeFileSync(png, Buffer.from(data, 'base64'))
  await page.send('Page.navigate', { url: 'about:blank' })
  page.close()
} else {
  try {
    execFileSync('timeout', ['40', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '--headless=new', ...keychainArgs(), '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--allow-file-access-from-files', `--user-data-dir=${dir}/profile`, '--window-size=1200,630', '--force-device-scale-factor=1', '--timeout=15000', '--virtual-time-budget=5000', `--screenshot=${png}`, `file://${file}`], { stdio: 'ignore', timeout: 60000 })
  } catch {
    // a timeout after the capture is fine
  }
}
if (!existsSync(png)) throw new Error('no screenshot was written')
const out = path.join(root, 'registry', 'assets', 'site', 'og-gulpill.jpg')
execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '85', png, '--out', out], { stdio: 'ignore' })
console.log('wrote', out)
