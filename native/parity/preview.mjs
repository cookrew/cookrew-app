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
const transcript = JSON.parse(await readFile(new URL('./ref-fixture/transcript.json', import.meta.url), 'utf8'))
const local = fx.machines.find((m) => m.local)
const snap = local.snapshot
const fleetListeners = new Set()
const sendFleet = (res) => res.write(`data: ${JSON.stringify({ type: 'snapshot', snapshot: snap })}\n\n`)
// ---- P2 prototype: a card's page copy (p2_replica.go) -------------------------------------
// The console's replica socket (`/api/socket-bridge?path=/api/browser/<id>/replica`) answered
// with one hand-built page: a hello and a full snapshot of a heading, a paragraph and a button.
// It is not a Mac; it exists so the copy's drawing and the finger's way to it can be looked at.
const p2Page = {
  t: 'rhello', v: 1, gen: 1, title: 'Replica prototype', vw: 640, vh: 420
}
const p2Node = (over) => ({ type: 1, name: 'div', publicId: '', systemId: '', id: 2, ...over })
const p2Snapshot = [{
  type: 2,
  timestamp: 1,
  data: {
    node: {
      type: 0,
      id: 1,
      childNodes: [{
        type: 1, name: 'html', publicId: '', systemId: '', id: 2, childNodes: [{
          type: 1, name: 'head', publicId: '', systemId: '', id: 3, childNodes: []
        }, {
          type: 1, name: 'body', publicId: '', systemId: '', id: 4, attributes: { style: 'margin:0;font:16px/1.4 -apple-system,system-ui,sans-serif;background:#fbf8f1;color:#1d1a16' }, childNodes: [
            p2Node({ id: 5, attributes: { style: 'padding:24px' }, childNodes: [
              { type: 1, name: 'h1', publicId: '', systemId: '', id: 6, attributes: { style: 'font:600 28px/1.2 inherit;margin:0 0 12px' }, childNodes: [{ type: 3, id: 7, textContent: 'A native copy, over the canvas' }] },
              { type: 1, name: 'p', publicId: '', systemId: '', id: 8, attributes: { style: 'margin:0 0 16px' }, childNodes: [{ type: 3, id: 9, textContent: 'This page is the renderer’s replica: rrweb replaying a snapshot into a sandboxed frame, told where the card is by Go.' }] },
              { type: 1, name: 'button', publicId: '', systemId: '', id: 10, attributes: { id: 'tap', style: 'font:inherit;padding:8px 14px;border:1px solid #1d1a16;border-radius:8px;background:#fff' }, childNodes: [{ type: 3, id: 11, textContent: 'TAP ME' }] }
            ] })
          ]
        }]
      }]
    }
  }
}]
const p2ReplicaSocket = (res, path) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  const put = (name, data) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
  put('id', { id: 'p2-replica-' + Date.now(), v: 2 })
  setTimeout(() => put('c', [1, JSON.stringify(p2Page)]), 30)
  setTimeout(() => put('c', [2, JSON.stringify({ t: 'rsnap', gen: 1, part: 0, parts: 1, data: JSON.stringify(p2Snapshot) })]), 60)
  console.log('p2 replica socket for', path)
}

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.wasm': 'application/wasm', '.png': 'image/png' }
const list = (active, seat) => ({ activeId: active, ...(seat ? { seat } : {}), workspaces: snap.workspaces.map((w) => ({ id: w.id, name: w.name, icon: w.icon, dir: w.dir ?? "~", dirs: w.dirs ?? [w.dir ?? "~"], brief: w.brief })) })
const canvas = (seat) => (!seat || seat === snap.focusedWorkspaceId)
  ? fx.canvas
  : (() => {
    const workspace = snap.workspaces.find((w) => w.id === seat)
    const dir = workspace?.dir ?? '~'
    return { name: workspace?.name ?? 'Workspace', dir, dirs: [dir], nodes: [], connections: [] }
  })()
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
  // An agent's transcript: the reference page's (ref-fixture/transcript.json).
  const stream = /^\/api\/terminal\/([^/]+)\/stream(\/open|\/live)?$/.exec(path)
  if (req.method === 'GET' && stream && (stream[2] || url.searchParams.has('limit'))) {
    const t = transcript.terminals[stream[1]] ?? { blocks: [], final: true }
    const last = t.blocks[t.blocks.length - 1]
    const tail = last ? { block: last, final: t.final, ordinal: last.ordinal, total: t.blocks.length } : null
    if (stream[2] === '/open') return json(res, { index: [], tail, backwardsCursor: null, source: 'file', anomalies: {}, rolledBack: [] })
    if (stream[2] === '/live') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'access-control-allow-origin': '*' })
      res.write(`event: hello\ndata: {}\n\n`)
      req.on('close', () => {})
      return
    }
    return json(res, { blocks: t.blocks.slice(-Number(url.searchParams.get('limit') || 20)), total: t.blocks.length, source: 'file' })
  }
  // An agent's pane: a hello, a whole frame, then a line every 1.5 s.
  const pty = /^\/api\/terminal\/([^/]+)\/stream$/.exec(path)
  if (req.method === 'GET' && pty) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'access-control-allow-origin': '*' })
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    send('hello', { cols: 96, rows: 28, stream: 'preview' })
    send('data', `\x1b[2J\x1b[H\x1b[1;38;2;168;105;43m${pty[1]}\x1b[0m in the preview relay\r\n\r\n\x1b[2m$\x1b[0m git diff --stat\r\n src/api/routes.ts | 12 \x1b[32m+++++++\x1b[31m-----\x1b[0m\r\n 1 file changed\r\n\r\n`)
    let n = 0
    const tick = setInterval(() => send('data', `\x1b[2m[${new Date().toISOString().slice(11, 19)}]\x1b[0m tick ${++n}\r\n`), 1500)
    req.on('close', () => clearInterval(tick))
    return
  }
  const resize = /^\/api\/terminal\/([^/]+)\/resize$/.exec(path)
  if (req.method === 'POST' && resize) {
    let body = ''
    for await (const chunk of req) body += chunk
    console.log(`resize → ${resize[1]}: ${body}`)
    return json(res, { ok: true })
  }
  // A workspace's directories (mobile-api.ts · /api/workspaces/:id/dirs, /primary) and brief.
  const dirs = /^\/api\/workspaces\/([^/]+)\/(dirs|primary)$/.exec(path)
  if (dirs && (req.method === 'POST' || req.method === 'DELETE')) {
    let body = ''
    for await (const chunk of req) body += chunk
    const p = String(JSON.parse(body || '{}').path ?? '').trim()
    const w = snap.workspaces.find((x) => x.id === dirs[1])
    if (!w || !p.startsWith('/')) return json(res, { error: 'An absolute path is needed' }, 400)
    w.dirs = w.dirs ?? [w.dir ?? '~']
    if (dirs[2] === 'primary') w.dirs = [p, ...w.dirs.filter((d) => d !== p)]
    else if (req.method === 'POST') w.dirs = w.dirs.includes(p) ? w.dirs : [...w.dirs, p]
    else if (w.dirs.length > 1) w.dirs = w.dirs.filter((d) => d !== p)
    w.dir = w.dirs[0]
    console.log(`dirs → ${w.name}: ${w.dirs.join(', ')}`)
    return json(res, list(seat ?? snap.focusedWorkspaceId))
  }
  const plan = /^\/api\/workspaces\/([^/]+)\/plan$/.exec(path)
  if (req.method === 'GET' && plan) {
    const w = snap.workspaces.find((x) => x.id === plan[1])
    if (!w) return json(res, { error: 'Workspace not found' }, 404)
    return json(res, { id: w.id, name: w.name, stops: w.agents.map((a) => a.name), notes: w.counts?.notes ?? 0, browsers: w.counts?.browsers ?? 0, keeps: w.dirs ?? [w.dir ?? '~'], forks: [] })
  }
  const gone = /^\/api\/workspaces\/([^/]+)$/.exec(path)
  if (req.method === 'DELETE' && gone) {
    if (snap.workspaces.length <= 1) return json(res, { error: 'The last workspace stays.' }, 400)
    snap.workspaces = snap.workspaces.filter((x) => x.id !== gone[1])
    if (snap.focusedWorkspaceId === gone[1]) snap.focusedWorkspaceId = snap.workspaces[0].id
    snap.rev++
    for (const listener of fleetListeners) sendFleet(listener)
    console.log(`removed workspace → ${gone[1]}`)
    return json(res, list(snap.focusedWorkspaceId))
  }
  if (req.method === 'POST' && path === '/api/workspaces/brief') {
    let body = ''
    for await (const chunk of req) body += chunk
    const input = JSON.parse(body || '{}')
    const w = snap.workspaces.find((x) => x.id === input.id)
    if (!w) return json(res, { error: 'Workspace not found' }, 404)
    w.brief = String(input.brief ?? '').trim()
    return json(res, list(seat ?? snap.focusedWorkspaceId))
  }
  const node = /^\/api\/nodes\/([^/]+)$/.exec(path)
  if (req.method === 'DELETE' && node) {
    console.log(`removed → ${node[1]}`)
    for (const w of snap.workspaces) w.agents = w.agents.filter((a) => a.id !== node[1])
    return json(res, { ok: true })
  }
  switch (`${req.method} ${path}`) {
    case 'GET /api/socket-bridge': {
      // P2 prototype: only the replica's path is answered here.
      if (String(url.searchParams.get('path') ?? '').endsWith('/replica')) return p2ReplicaSocket(res, url.searchParams.get('path'))
      break
    }
    case 'GET /api/workspace': return json(res, canvas(seat))
    case 'GET /api/workspaces': return json(res, list(seat ?? snap.focusedWorkspaceId))
    case 'GET /api/skin': return json(res, { skin: 'ink' })
    case 'GET /api/fleet/gauges': return json(res, local.gauges)
    case 'GET /api/activity': return json(res, fx.activity ?? [])
    case 'GET /api/teams': return json(res, [])
    case 'GET /api/workspaces/shots': return json(res, {})
    case 'POST /api/workspaces/rename':
    case 'POST /api/workspaces/icon': {
      let body = ''
      for await (const chunk of req) body += chunk
      let input
      try { input = JSON.parse(body) } catch { return json(res, { error: 'Invalid request' }, 400) }
      const workspace = snap.workspaces.find((w) => w.id === input.id)
      if (!workspace) return json(res, { error: 'Workspace not found' }, 404)
      if (path.endsWith('/rename')) {
        const name = String(input.name ?? '').trim()
        if (!name) return json(res, { error: 'Give it a name.' }, 400)
        if (snap.workspaces.some((w) => w !== workspace && w.name === name)) return json(res, { error: 'That name is already taken.' }, 400)
        workspace.name = name
        if (workspace.id === snap.focusedWorkspaceId) fx.canvas.name = name
      } else {
        workspace.icon = input.icon
      }
      snap.rev++
      for (const listener of fleetListeners) sendFleet(listener)
      return json(res, list(seat ?? snap.focusedWorkspaceId))
    }
    case 'POST /api/workspaces/check':
    case 'POST /api/workspaces': {
      let body = ''
      for await (const chunk of req) body += chunk
      let input
      try { input = JSON.parse(body) } catch { return json(res, { error: 'Invalid request' }, 400) }
      const name = String(input.name ?? '').trim()
      const suggestedDir = '/demo/workspaces'
      const dir = String(input.dir ?? '').trim() || suggestedDir
      const reason = name ? undefined : 'Give it a name to create it.'
      if (path.endsWith('/check')) return json(res, { ok: !reason, name, dir, reason, notes: [], suggestedDir })
      if (reason) return json(res, { error: reason }, 400)
      const id = `preview-${crypto.randomUUID()}`
      snap.workspaces.push({ id, name, dir, icon: null, agents: [], counts: { agents: 0, browsers: 0, notes: 0, waiting: 0 } })
      snap.rev++
      for (const listener of fleetListeners) sendFleet(listener)
      return json(res, { id, name, dir, seat: id })
    }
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
      sendFleet(res)
      fleetListeners.add(res)
      res.once('close', () => fleetListeners.delete(res))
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
