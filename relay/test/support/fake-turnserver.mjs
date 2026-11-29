/**
 * A STAND-IN FOR coturn's `turnserver`, as far as the supervisor can tell one
 * apart: it answers `--version`, reads the config it is handed with `-c`,
 * and then does what the test asked of it (`--fake-mode=`):
 *
 *   reply    answer STUN binding requests on 127.0.0.1:<listening-port>
 *            (`--fake-replies=N` stops answering after N;
 *            `--fake-skip=N` ignores the first N, then answers)
 *   silent   stay up and answer nothing
 *   exit     exit with `--fake-code` after `--fake-after` ms
 *   hang     stay up, answer nothing, and ignore SIGTERM
 *
 * Everything it sees is appended to `--fake-record` as one JSON line per
 * event, so a test can read what a real coturn would have been given.
 * `--fake-leak` prints the shared secret the way a careless server might.
 */
import dgram from 'node:dgram'
import { appendFileSync, readFileSync, statSync } from 'node:fs'

const all = process.argv.slice(2)
const own = Object.fromEntries(
  all
    .filter((arg) => arg.startsWith('--fake-'))
    .map((arg) => {
      const [key, ...value] = arg.slice('--fake-'.length).split('=')
      return [key, value.join('=')]
    })
)
const args = all.filter((arg) => !arg.startsWith('--fake-'))
const record = (event) => {
  if (own.record) appendFileSync(own.record, `${JSON.stringify({ pid: process.pid, ...event })}\n`)
}

if (args.includes('--version')) {
  process.stdout.write(`${own.version ?? '4.6.2'}\n`)
  process.exit(0)
}

const configAt = args[args.indexOf('-c') + 1]
const config = readFileSync(configAt, 'utf8')
const setting = (key) => new RegExp(`^${key}=(.*)$`, 'm').exec(config)?.[1] ?? null
const port = Number(setting('listening-port'))

process.on('SIGUSR2', () => record({ event: 'sigusr2' }))
const keepAlive = () => setInterval(() => undefined, 1_000)

switch (own.mode) {
  case 'exit':
    setTimeout(() => process.exit(Number(own.code ?? '1')), Number(own.after ?? '0'))
    break
  case 'hang':
    process.on('SIGTERM', () => record({ event: 'sigterm-ignored' }))
    keepAlive()
    break
  case 'silent':
    process.on('SIGTERM', () => {
      record({ event: 'sigterm' })
      process.exit(0)
    })
    keepAlive()
    break
  case 'reply': {
    const limit = own.replies === undefined ? Infinity : Number(own.replies)
    const skip = Number(own.skip ?? '0')
    let replies = 0
    let seen = 0
    const socket = dgram.createSocket('udp4')
    socket.on('message', (message, from) => {
      const binding = message.length >= 20 && message.readUInt16BE(0) === 0x0001 && message.readUInt32BE(4) === 0x2112a442
      if (!binding) return
      seen += 1
      if (seen <= skip || replies >= limit) return
      replies += 1
      const answer = Buffer.alloc(20)
      answer.writeUInt16BE(0x0101, 0)
      answer.writeUInt16BE(0, 2)
      message.copy(answer, 4, 4, 20)
      socket.send(answer, from.port, from.address)
    })
    socket.bind(port, '127.0.0.1')
    process.on('SIGTERM', () => {
      record({ event: 'sigterm' })
      socket.close()
      process.exit(0)
    })
    keepAlive()
    break
  }
  default:
    process.stderr.write(`fake-turnserver: no such mode ${own.mode}\n`)
    process.exit(2)
}

// Recorded only once every mode's handlers are installed: a parent that reads
// `start` and sends SIGTERM at once must find the handler already there
// (2026-11-29: the recorder raced the first signal and the suite flaked).
record({ event: 'start', args, configMode: statSync(configAt).mode & 0o777, env: Object.keys(process.env).sort() })
process.stdout.write('0: : INFO: Coturn Version Coturn-fake\n0: : INFO: Listener address to use: 127.0.0.1\n')
if (own.leak !== undefined) process.stdout.write(`0: : INFO: static-auth-secret=${setting('static-auth-secret')}\n`)
