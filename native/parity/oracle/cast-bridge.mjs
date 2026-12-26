// A browser card's live view as this Mac serves it over the relay, for the Go view's tests: the REAL bridged
// session (socket-bridge.ts) under the REAL H.264 sender (cast-video-out.ts), with a stand-in for Chrome and
// for the encoder. A viewer that says it decodes H.264 is sent `chunks` pictures, one every `everyMs`.
//
// node cast-bridge.mjs '<config json>'  → prints {"port":N} once listening.
// config: { chunks, everyMs, chunkBytes?, upMs? (how long each POST is on its way up), acks? (false: an older Mac,
// whose hello does not offer `v`) }
// GET /__log answers { posts: [the bodies as posted], heard: [the messages the viewer's socket was sent], last: n }.
import { build } from 'esbuild'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [out] } = await build({
  absWorkingDir: repo, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error', external: ['electron'],
  stdin: {
    contents: `
export { createSocketBridge } from './src/main/socket-bridge.ts'
export { VideoOut } from './src/main/cast-video-out.ts'
export { CAST_CODEC, sanitizeVideoAck, isVideoKeyAsk } from './src/shared/cast-video.ts'
`,
    resolveDir: repo, loader: 'ts',
  },
})
const v = await import(`data:text/javascript;base64,${Buffer.from(out.contents).toString('base64')}`)
const config = JSON.parse(process.argv[2] ?? '{}')
const data = Buffer.alloc(config.chunkBytes ?? 2000, 1).toString('base64')

const posts = []
const heard = []
let last = 0

const picture = (seq) => ({
  seq, base64: `pic${seq}`, bytes: Buffer.from(`pic${seq}`), size: { width: 64, height: 48 },
  meta: { displayScale: 1, pageScaleFactor: 1, mobile: false, revision: 1 },
})

const dial = (deps) => {
  const say = (message) => deps.onMessage(JSON.stringify(message))
  let video = null
  let timer = null
  const start = () => {
    say({ t: 'video', codec: v.CAST_CODEC, scaleMax: 2 })
    video = new v.VideoOut({
      session: { encode: async (_picture, key) => ({ data, key }), close: () => undefined },
      codec: v.CAST_CODEC, ackPosts: true,
      send: (message) => { last = message.n ?? last; say(message) },
      ready: () => true, onceReady: () => undefined, delivered: () => undefined, failed: () => undefined,
    })
    let seq = 0
    timer = setInterval(() => {
      if (last >= config.chunks) return clearInterval(timer), video.close()
      video.offer(picture(++seq), { displayScale: 1, viewportWidth: 64, viewportHeight: 48 })
    }, config.everyMs)
  }
  setImmediate(() => {
    deps.onOpen()
    say({ t: 'ready', w: 64, h: 48, mobile: false, revision: 1, scaleMax: 1 })
  })
  return {
    send: (text) => {
      heard.push(text)
      const message = JSON.parse(text)
      if (message.t === 'codecs' && message.h264 === true && !video) start()
      const n = v.sanitizeVideoAck(message)
      if (n !== null) video?.ack(n)
      if (v.isVideoKeyAsk(message)) video?.keyAsked()
    },
    close: () => { clearInterval(timer); video?.close() },
    pause: () => undefined, resume: () => undefined,
  }
}

const bridge = v.createSocketBridge({ dial })
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://mac.invalid')
  if (url.pathname === '/__log') return res.end(JSON.stringify({ posts, heard, last }))
  if (url.pathname === '/api/socket-bridge') {
    if (config.acks === false) {
      req.headers['accept-encoding'] = 'identity'
      const write = res.write.bind(res)
      res.write = (text, ...rest) => write(String(text).replace(',"acks":true', ''), ...rest)
    }
    if (!bridge.open(url.searchParams.get('path') ?? '', res, 'tok', { v: Number(url.searchParams.get('v')) })) res.writeHead(400).end()
    return
  }
  const post = url.pathname.match(/^\/api\/socket-bridge\/([0-9a-f-]{36})$/)
  if (!post || req.method !== 'POST') return res.writeHead(404).end()
  const parts = []
  for await (const part of req) parts.push(part)
  const body = JSON.parse(Buffer.concat(parts).toString())
  posts.push(body)
  setTimeout(() => res.writeHead(bridge.post(post[1], body, 'tok') ? 204 : 404).end(), config.upMs ?? 0)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
process.stdout.write(JSON.stringify({ port: server.address().port }) + '\n')
process.stdin.on('end', () => process.exit(0))
process.stdin.resume()
