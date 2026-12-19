// Serve the built console against a local relay that answers with the demo
// cast (app/testdata/fleet.json, the cast the parity pictures are of).
// Run after `go tool mygo build -platform web`:
//
//   node parity/preview.mjs   →  http://127.0.0.1:18680/?machine=preview
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname } from 'node:path'

const port = 18680
const origin = `http://127.0.0.1:${port}`
const showBackgroundActivity = process.argv.includes('--background-activity')
const output = new URL('../build/web/', import.meta.url)
const fx = JSON.parse(await readFile(new URL('../app/testdata/fleet.json', import.meta.url), 'utf8'))
const transcript = JSON.parse(await readFile(new URL('./ref-fixture/transcript.json', import.meta.url), 'utf8'))
const local = fx.machines.find((m) => m.local)
const snap = local.snapshot
// Optional, in-memory group chat for the mobile handoff preview. No real agent is contacted.
const ideas = process.argv.includes('--ideas') ? {
  loose: [
    { id: 1, who: 'Mia', at: Date.now() - 60000, text: 'Flag any breaking changes.' },
    { id: 2, who: 'Kai', at: Date.now(), text: 'Add a migration example, too.' }
  ],
  taken: []
} : null
let nextIdea = 3
const attachments = []
const fleetListeners = new Set()
const activityListeners = new Set()
const sendFleet = (res) => res.write(`data: ${JSON.stringify({ type: 'snapshot', snapshot: snap })}\n\n`)
// ---- P2 prototype: a card's page copy (p2_replica.go) -------------------------------------
// The console's replica socket (`/api/socket-bridge?path=/api/browser/<id>/replica`) answered
// with one hand-built page: a hello and a full snapshot of a heading, a paragraph and a button.
// It is not a Mac; it exists so the copy's drawing and the finger's way to it can be looked at.
const p2Page = { t: 'rhello', v: 1, gen: 1, title: 'Replica prototype', vw: 640, vh: 420 }
// A page rrweb itself recorded (native/replica/record.ts, then ref-fixture/p2-replica.json):
// the copy in the console is fed a real snapshot, not a hand-built tree.
const p2Snapshot = JSON.parse(await readFile(new URL('./ref-fixture/p2-replica.json', import.meta.url), 'utf8'))
const p2ReplicaSocket = (res, path) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  const put = (name, data) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
  put('id', { id: 'p2-replica-' + Date.now(), v: 2 })
  setTimeout(() => put('c', [1, JSON.stringify(p2Page)]), 40)
  setTimeout(() => put('c', [2, JSON.stringify({ t: 'rsnap', gen: 1, part: 0, parts: 1, data: JSON.stringify(p2Snapshot) })]), 80)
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
  if (ideas && (path === '/api/loose' || path.startsWith('/api/loose/'))) {
    if (req.method === 'GET') return json(res, ideas)
    if (req.method === 'DELETE') {
      ideas.loose = ideas.loose.filter(w => w.id !== Number(path.split('/').pop()))
      return json(res, { ok: true })
    }
    let body = ''
    for await (const chunk of req) body += chunk
    let input
    try { input = JSON.parse(body) } catch { return json(res, { error: 'Invalid request' }, 400) }
    if (path === '/api/loose') {
      const word = { id: nextIdea++, at: Date.now(), who: input.who, text: input.text }
      ideas.loose.push(word)
      return json(res, word)
    }
    const { terminalId, words, who } = input
    const agent = snap.workspaces.flatMap(w => w.agents).find(a => a.id === terminalId)
    const activity = fx.activity.find(a => a.terminalId === terminalId)
    if (!agent || !activity) return json(res, { error: 'No preview agent' }, 404)
    const lines = [...ideas.loose, { who, text: words }]
    const at = Date.now()
    const take = { terminalId, at, texts: lines.map(w => w.text), who: lines.map(w => w.who || '') }
    ideas.taken.push(take)
    ideas.loose = []
    const prompt = lines.map(w => w.who ? w.who + ': ' + w.text : w.text).join('\n')
    Object.assign(agent, { task: prompt, phase: 'thinking', phaseSince: at, reply: null })
    Object.assign(activity, { prompt, phase: 'thinking', turnStartedAt: at, updatedAt: at, reply: null })
    activity.turnCount++
    for (const client of activityListeners) client.write(`event: activity\ndata: ${JSON.stringify(activity)}\n\n`)
    fleetListeners.forEach(sendFleet)
    return json(res, { take })
  }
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
    case 'POST /api/attachments': {
      // What the page saved on "the agents' machine" (a drop, a paste): kept in memory, not on disk,
      // and listed at GET /__attachments so a check can see the bytes arrived, not a browser path.
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = Buffer.concat(chunks)
      const name = (url.searchParams.get('name') ?? 'file').replaceAll('/', '_')
      attachments.push({ name, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') })
      return json(res, { path: `/preview/attachments/${name}` })
    }
    case 'GET /__attachments': return json(res, attachments)
    case 'GET /p2-record.html': {
      // The recorder page the snapshot above came from (native/replica/record.js).
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end('<!doctype html><html><body><script src="/p2-record.js"></script></body></html>')
    }
    case 'GET /p2-record.js': {
      const js = await readFile(new URL('../replica/record.js', import.meta.url), 'utf8')
      res.writeHead(200, { 'content-type': 'text/javascript' })
      return res.end(js)
    }
    case 'GET /api/socket-bridge': {
      // P2 prototype: only the replica's path is answered here.
      // The renderer asks with `?enc=gzip&native=1` after the socket path, so the path CONTAINS '/replica'.
      if (String(url.searchParams.get('path') ?? '').includes('/replica')) return p2ReplicaSocket(res, url.searchParams.get('path'))
      break
    }
    case 'GET /api/workspace': return json(res, canvas(seat))
    case 'GET /api/workspaces': return json(res, list(seat ?? snap.focusedWorkspaceId))
    case 'GET /api/skin': return json(res, { skin: 'ink' })
    case 'GET /api/fleet/gauges': return json(res, local.gauges)
    // Local fixtures for the same batch tuning endpoint the phone reads.
    case 'GET /api/tuning': return json(res, {
      'rr-planner': { effort: 'high' }, 'rr-reviewer': { effort: 'xhigh' },
      'rr-checker': { effort: 'medium' }, 'ds-writer': { effort: 'low' },
      'ds-editor': { effort: 'high' }
    })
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
    case 'GET /api/events': {
      sse(res)
      if (ideas) {
        activityListeners.add(res)
        res.once('close', () => activityListeners.delete(res))
      }
      if (!url.searchParams.has('boot')) res.write(`event: workspace\ndata: ${JSON.stringify(canvas(seat))}\n\n`)
      res.write(`event: workspaces\ndata: ${JSON.stringify(list(seat ?? snap.focusedWorkspaceId))}\n\n`)
      if (showBackgroundActivity) {
        const startedAt = Date.now() - 42_000
        const lists = { 'rr-checker': [{ id: 'demo-shell', kind: 'shell', description: 'Build the console', startedAt }] }
        res.write(`event: monitors-all\ndata: ${JSON.stringify({ lists })}\n\n`)
      }
      console.log(`stream → ${seat ?? 'desktop focus'}`)
      return hold(res)
    }
  }
  // The replica stage's bundle, fetched only when the stage opens (app/p2_replica_js.go · p2ReplicaLoad).
  const replica = new URL('../app/p2_replica_stage.js', import.meta.url)
  if (url.pathname === '/p2_replica_stage.js') {
    res.writeHead(200, { 'Content-Type': types['.js'], 'Access-Control-Allow-Origin': '*' })
    return res.end(await readFile(replica))
  }
  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
  // Read the folder on each request: a rebuild renames the hashed .wasm.
  if (!(await readdir(output)).includes(file)) return json(res, { error: 'Not found' }, 404)
  const data = await readFile(new URL(file, output))
  res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' })
  if (file !== 'index.html') return res.end(data)
  const pin = `sha384-${createHash('sha384').update(await readFile(replica)).digest('base64')}`
  res.end(data.toString().replace('<head>', `<head><meta name="cookrew-api" content="${origin}">` +
    `<meta name="cookrew-replica" content="/p2_replica_stage.js" data-integrity="${pin}">`))
}).listen(port, '127.0.0.1', () => console.log(`${origin}/?machine=preview`))
