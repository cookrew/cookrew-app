// A local stand-in for Cloudflare Pages, enough to check a console build:
// static files, `_headers` (every matching block applies; a header two blocks
// set is joined with a comma, as Pages does), and no 404.html, so any address
// without a file is answered with /index.html (200).
//
//   node native/parity/pages-serve.mjs <dir> <port> [--api http://127.0.0.1:18680] [--swap <dir2>]
//
// Text, scripts and Wasm go out brotli-compressed when asked for (as the host does;
// quality 5, kept per file).
// --api forwards /api/* to a fake Mac (parity/preview.mjs), every request header with it;
// --v2 forwards /v2/* there too (a registry on the console's own origin, for a fixture). POST /__swap (loopback
// only) switches the served directory to --swap's: a deploy, for the worker test.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'

const [dirArg, portArg, ...rest] = process.argv.slice(2)
const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined }
let dir = resolve(dirArg)
const swap = flag('--swap') && resolve(flag('--swap'))
const api = flag('--api')
const forwardV2 = rest.includes('--v2')
const port = Number(portArg)
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.css': 'text/css', '.woff2': 'font/woff2' }

function rules() {
  const blocks = []
  let cur = null
  const text = existsSync(join(dir, '_headers')) ? readFileSync(join(dir, '_headers'), 'utf8') : ''
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    if (!/^\s/.test(line)) { cur = { pattern: line.trim(), headers: [] }; blocks.push(cur); continue }
    const at = line.indexOf(':')
    cur?.headers.push([line.slice(0, at).trim(), line.slice(at + 1).trim()])
  }
  return blocks
}
const matches = (pattern, path) => (pattern.endsWith('/*') ? path.startsWith(pattern.slice(0, -1)) : pattern === path)

const packed = new Map()
createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`)
  if (req.method === 'POST' && url.pathname === '/__swap' && swap) { dir = swap; res.end('swapped'); return }
  if (api && (url.pathname.startsWith('/api/') || (forwardV2 && url.pathname.startsWith('/v2/')))) {
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !['host', 'connection', 'content-length', 'accept-encoding'].includes(k)))
    const upstream = await fetch(api + url.pathname + url.search, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : req, duplex: 'half' })
    const back = Object.fromEntries([...upstream.headers].filter(([k]) => !['content-encoding', 'content-length', 'transfer-encoding'].includes(k)))
    res.writeHead(upstream.status, back)
    if (upstream.body) for await (const chunk of upstream.body) res.write(chunk)
    res.end()
    return
  }
  let path = decodeURIComponent(url.pathname)
  let file = normalize(join(dir, path))
  if (!file.startsWith(dir)) { res.writeHead(400).end(); return }
  if (path.endsWith('/')) file = join(file, 'index.html')
  if (!existsSync(file) || !statSync(file).isFile() || path.split('/').pop() === '_headers') file = join(dir, 'index.html')
  const headers = { 'content-type': types[extname(file)] ?? 'application/octet-stream' }
  for (const block of rules()) {
    if (!matches(block.pattern, path)) continue
    for (const [k, v] of block.headers) { const key = k.toLowerCase(); headers[key] = headers[key] && key !== 'content-type' ? `${headers[key]}, ${v}` : v }
  }
  let body = readFileSync(file)
  if (/\bbr\b/.test(req.headers['accept-encoding'] ?? '') && /\.(wasm|js|html|json|css|webmanifest)$/.test(file)) {
    const key = file + ':' + body.length
    body = packed.get(key) ?? packed.set(key, brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })).get(key)
    headers['content-encoding'] = 'br'
    headers.vary = 'Accept-Encoding'
  }
  headers['content-length'] = body.length
  res.writeHead(200, headers)
  res.end(req.method === 'HEAD' ? undefined : body)
}).listen(port, '127.0.0.1', () => console.log(`pages stand-in ${dir} on http://127.0.0.1:${port}`))
