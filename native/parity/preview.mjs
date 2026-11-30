// Serve the built console against a local relay that answers with the demo
// cast (app/testdata/fleet.json, the cast the parity pictures are of).
// Run after `go tool mygo build -platform web`:
//
//   node parity/preview.mjs   →  http://127.0.0.1:18680/?machine=preview
import { readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname } from 'node:path'

const port = 18680
const origin = `http://127.0.0.1:${port}`
const output = new URL('../build/web/', import.meta.url)
const fx = JSON.parse(await readFile(new URL('../app/testdata/fleet.json', import.meta.url), 'utf8'))
const local = fx.machines.find((m) => m.local)
const snap = local.snapshot
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.wasm': 'application/wasm', '.png': 'image/png' }
const list = (active, seat) => ({ activeId: active, ...(seat ? { seat } : {}), workspaces: snap.workspaces.map((w) => ({ id: w.id, name: w.name, icon: w.icon })) })
const canvas = (seat) => (!seat || seat === snap.focusedWorkspaceId)
  ? fx.canvas
  : { name: snap.workspaces.find((w) => w.id === seat)?.name ?? 'Workspace', dir: '~', dirs: ['~'], nodes: [], connections: [] }
const json = (res, value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
const sse = (res) => res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
const hold = (res) => { const timer = setInterval(() => res.write(': keep-alive\n\n'), 15000); res.once('close', () => clearInterval(timer)) }

createServer(async (req, res) => {
  const url = new URL(req.url, origin)
  const seat = url.searchParams.get('seat')
  const path = url.pathname.replace(/^\/api\/m\/preview/, '')
  const raw = /^\/api\/terminal\/([^/]+)\/raw$/.exec(path)
  if (req.method === 'POST' && raw) {
    let body = ''
    for await (const chunk of req) body += chunk
    console.log(`typed → ${raw[1]}: ${JSON.stringify(JSON.parse(body).data)}`)
    return json(res, { ok: true })
  }
  const node = /^\/api\/nodes\/([^/]+)$/.exec(path)
  if (req.method === 'DELETE' && node) {
    console.log(`removed → ${node[1]}`)
    for (const w of snap.workspaces) w.agents = w.agents.filter((a) => a.id !== node[1])
    return json(res, { ok: true })
  }
  switch (`${req.method} ${path}`) {
    case 'GET /api/workspace': return json(res, canvas(seat))
    case 'GET /api/workspaces': return json(res, list(seat ?? snap.focusedWorkspaceId))
    case 'GET /api/skin': return json(res, { skin: 'ink' })
    case 'GET /api/fleet/gauges': return json(res, local.gauges)
    case 'GET /api/activity': return json(res, fx.activity ?? [])
    case 'POST /api/workspaces/switch': {
      let body = ''
      for await (const chunk of req) body += chunk
      let id
      try { id = JSON.parse(body).id } catch { return json(res, { error: 'Invalid request' }, 400) }
      if (!snap.workspaces.some((w) => w.id === id)) return json(res, { error: 'Workspace not found' }, 404)
      console.log(`switch → ${id}`)
      return json(res, list(id, id))
    }
    case 'GET /api/fleet/stream':
      sse(res)
      res.write(`data: ${JSON.stringify({ type: 'snapshot', snapshot: snap })}\n\n`)
      console.log('fleet stream')
      return hold(res)
    case 'GET /api/events':
      sse(res)
      if (!url.searchParams.has('boot')) res.write(`event: workspace\ndata: ${JSON.stringify(canvas(seat))}\n\n`)
      res.write(`event: workspaces\ndata: ${JSON.stringify(list(seat ?? snap.focusedWorkspaceId))}\n\n`)
      console.log(`stream → ${seat ?? 'desktop focus'}`)
      return hold(res)
  }
  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
  // Read the folder on each request: a rebuild renames the hashed .wasm.
  if (!(await readdir(output)).includes(file)) return json(res, { error: 'Not found' }, 404)
  const data = await readFile(new URL(file, output))
  res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' })
  res.end(file === 'index.html' ? data.toString().replace('<head>', `<head><meta name="cookrew-api" content="${origin}">`) : data)
}).listen(port, '127.0.0.1', () => console.log(`${origin}/?machine=preview`))
