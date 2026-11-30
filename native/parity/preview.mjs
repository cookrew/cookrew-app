// Serve the built Console against a local, two-workspace relay fixture.
// Run from any directory after `go tool mygo build -platform web`.
import { readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname } from 'node:path'

const port = 18680
const origin = `http://127.0.0.1:${port}`
const output = new URL('../build/web/', import.meta.url)
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.wasm': 'application/wasm', '.png': 'image/png' }
const workspaces = [
  { id: 'one', name: 'Cookrew Dev', icon: '🗂' },
  { id: 'two', name: 'Playground', icon: '🗂' }
]
const list = { activeId: 'one', workspaces }
const board = (seat) => seat === 'two'
  ? { name: 'Playground', nodes: [{ id: 'note', name: 'Notes', kind: 'note' }] }
  : { name: 'Cookrew Dev', nodes: [{ id: 'agent', name: 'Relay', kind: 'terminal' }] }
const json = (res, value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))

createServer(async (req, res) => {
  const url = new URL(req.url, origin)
  const seat = url.searchParams.get('seat')
  switch (`${req.method} ${url.pathname}`) {
    case 'GET /api/m/preview/api/workspace': return json(res, board(seat))
    case 'GET /api/m/preview/api/workspaces': return json(res, list)
    case 'GET /api/m/preview/api/skin': return json(res, { skin: 'ink' })
    case 'POST /api/m/preview/api/workspaces/switch': {
      let body = ''
      for await (const chunk of req) body += chunk
      let id
      try { id = JSON.parse(body).id } catch { return json(res, { error: 'Invalid request' }, 400) }
      if (!workspaces.some((ws) => ws.id === id)) return json(res, { error: 'Workspace not found' }, 404)
      console.log(`switch → ${id}`)
      return json(res, { ...list, activeId: id, seat: id })
    }
    case 'GET /api/m/preview/api/events': {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      if (!url.searchParams.has('boot')) res.write(`event: workspace\ndata: ${JSON.stringify(board(seat))}\n\n`)
      res.write(`event: workspaces\ndata: ${JSON.stringify(list)}\n\n`)
      console.log(`stream → ${seat ?? 'desktop focus'}`)
      const timer = setInterval(() => res.write(': keep-alive\n\n'), 15000)
      res.once('close', () => clearInterval(timer))
      return
    }
  }
  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
  // Read the folder on each request: a rebuild renames the hashed .wasm.
  if (!(await readdir(output)).includes(file)) return json(res, { error: 'Not found' }, 404)
  const data = await readFile(new URL(file, output))
  res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' })
  res.end(file === 'index.html' ? data.toString().replace('<head>', `<head><meta name="cookrew-api" content="${origin}">`) : data)
}).listen(port, '127.0.0.1', () => console.log(`${origin}/?machine=preview`))
