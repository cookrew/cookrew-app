/**
 * THE LAYOUT STREAM'S FIDELITY FIXTURE (layout-phone-real-chrome.integration.test.ts): one phone-width page with
 * what real pages are made of — headings, Latin and CJK paragraphs, a list with markers, a rounded card with a
 * shadow and a border, a gradient, buttons, a text field with a value and one with a placeholder, a checkbox, an
 * inline SVG icon, a fixed header and a picture the page loads over http — plus a tiny PNG maker for the picture.
 */
import { crc32, deflateSync } from 'node:zlib'

/** A w x h RGB PNG of a diagonal colour ramp. */
export function rampPng(w = 120, h = 80): Buffer {
  const rows = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y += 1) {
    const row = y * (w * 3 + 1)
    rows[row] = 0
    for (let x = 0; x < w; x += 1) {
      rows[row + 1 + x * 3] = Math.round((x / w) * 255)
      rows[row + 2 + x * 3] = Math.round((y / h) * 255)
      rows[row + 3 + x * 3] = 160
    }
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body) >>> 0)
    return Buffer.concat([length, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

const LOREM = 'The layout stream lets the Mac lay a page out and the phone draw it, scroll it and zoom it without a round trip.'
const CJK = '这一版可以了：页面在 Mac 上由真正的 Chrome 排版，手机用自己的字体在相同的位置绘制，滚动在本地完成。'

export const FIXTURE_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body { margin: 0; font: 16px/1.5 -apple-system, system-ui, sans-serif; color: #1d1d1f; background: #f6f6f8; }
  header { position: fixed; top: 0; left: 0; right: 0; height: 48px; background: #1d4ed8; color: #fff; font-weight: 600; padding: 12px 16px; box-sizing: border-box; }
  main { padding: 64px 16px 24px; }
  h1 { font-size: 26px; margin: 8px 0 12px; }
  h2 { font-size: 19px; margin: 20px 0 8px; color: #334155; }
  .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; box-shadow: 0 4px 14px rgba(15, 23, 42, 0.12); padding: 14px 16px; margin: 14px 0; }
  .banner { height: 72px; border-radius: 12px; background: linear-gradient(90deg, #f97316, #db2777); color: #fff; padding: 14px; box-sizing: border-box; font-weight: 700; }
  button { font: 600 15px system-ui, sans-serif; padding: 10px 16px; border-radius: 10px; border: 0; background: #0f766e; color: #fff; margin-right: 8px; }
  button.ghost { background: transparent; color: #0f766e; border: 2px solid #0f766e; }
  input[type=text] { font: 16px system-ui, sans-serif; width: 100%; box-sizing: border-box; padding: 8px 10px; border: 1px solid #94a3b8; border-radius: 8px; margin: 6px 0; background: #fff; }
  ul { padding-left: 22px; }
  li { margin: 4px 0; }
  .row { display: flex; align-items: center; gap: 10px; }
  small { color: #64748b; }
  a { color: #1d4ed8; text-decoration: underline; }
</style></head><body>
<header>Cookrew · layout</header>
<main>
  <h1>Chrome lays out, the phone draws</h1>
  <p>${LOREM}</p>
  <p lang="zh">${CJK}</p>
  <div class="banner">A gradient banner</div>
  <div class="card">
    <div class="row"><svg width="28" height="28" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#22c55e"/><path d="M7 12l3 3 7-7" stroke="#fff" stroke-width="2.5" fill="none"/></svg><b>Card with a shadow</b></div>
    <p>Rounded corners, a one-pixel border and a soft shadow, with <a href="#">a link</a> and <i>italic</i> words.</p>
    <img src="/ramp.png" width="120" height="80" alt="">
  </div>
  <h2>Form</h2>
  <input type="text" value="A value typed before">
  <input type="text" placeholder="Search the page">
  <div class="row"><input type="checkbox" checked> <span>Remember this device</span></div>
  <p><button>Continue</button><button class="ghost">Cancel</button></p>
  <h2>List</h2>
  <ul>${Array.from({ length: 8 }, (_, i) => `<li>Item ${i + 1}: ${LOREM.slice(0, 40 + i * 6)}</li>`).join('')}</ul>
  ${Array.from({ length: 6 }, (_, i) => `<div class="card"><b>Section ${i + 1}</b><p>${i % 2 ? CJK : LOREM}</p><small>${'Footnote '.repeat(3 + i)}</small></div>`).join('')}
</main></body></html>`
