// WHAT THE PRESET GAMES SHARE (cookrew.dev/play). A table's page runs in a frame with no network
// (registry/src/apps-host.ts), so three.js cannot be fetched there: it travels inside the page,
// gzipped, and the page unpacks it itself. A page with <!--three--> in it gets `window.threeReady`,
// a promise of THREE, or of null where it cannot run (the page then draws flat).
//
// three.b64 is three.js r160: the classes the games use, bundled with esbuild (--minify
// --format=iife --global-name=THREE), gzip -9, base64. Its licence:
//
//   The MIT License. Copyright © 2010-2023 three.js authors
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software
//   and associated documentation files (the "Software"), to deal in the Software without
//   restriction, including without limitation the rights to use, copy, modify, merge, publish,
//   distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
//   Software is furnished to do so, subject to the following conditions: The above copyright
//   notice and this permission notice shall be included in all copies or substantial portions of
//   the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
//   PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
//   LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
//   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
//   DEALINGS IN THE SOFTWARE.
import { readFileSync } from 'node:fs'

const here = (name) => new URL(`./${name}`, import.meta.url)

const loader = (b64) => `<script>/* three.js r160, MIT License, Copyright 2010-2023 three.js authors; the full notice is in play-kit.mjs (cookrew.dev/play/play-kit.mjs) */
window.threeReady=(async function(){try{
if(!window.DecompressionStream||!window.WebGLRenderingContext)return null
var b=atob("${b64}"),u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i)
var code=await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
var s=document.createElement('script');s.textContent=code;document.head.appendChild(s)
return window.THREE||null}catch(e){return null}})()</script>`

/** A game's page from its file beside this one, three.js packed in where it asks for it. */
export function gamePage(name) {
  const html = readFileSync(here(name), 'utf8')
  return html.includes('<!--three-->') ? html.replace('<!--three-->', loader(readFileSync(here('three.b64'), 'utf8').trim())) : html
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** The page a ticket's card becomes once its table is over: the standings, nothing to press. */
export function resultPage(title, words, rows) {
  const lines = rows.map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('')
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:16px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#141a2b;color:#eef1f8}
main{padding:24px;min-width:260px}h1{font-size:22px;margin:0 0 4px}p{opacity:.65;margin:0 0 14px}table{border-collapse:collapse;width:100%}td{padding:8px 10px;border-bottom:1px solid #2b3550}td:last-child{text-align:right}</style>
<main><h1>${esc(title)}</h1><p>${esc(words)}</p><table>${lines}</table></main>`
}
