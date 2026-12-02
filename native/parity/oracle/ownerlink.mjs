// Oracle for native/core/ownerlink: the TypeScript codec answers.
//
// stdin: JSON lines {"op":"encode","frame":<frame, bytes as {"__b64":…}>}
//                or {"op":"decode","line":"<a wire line>"}
// stdout: one JSON line per input, the wire form owner-link.ts produces
// (encode) or the decoded value with bytes as {"__b64":…} (decode).
//
//   node native/parity/oracle/ownerlink.mjs < cases.jsonl
import { createInterface } from 'node:readline'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const { encodeFrame, decodeLine } = await import(pathToFileURL(path.join(root, 'src/main/daemon/owner-link.ts')).href)

const toBytes = (v) => {
  if (Array.isArray(v)) return v.map(toBytes)
  if (v && typeof v === 'object') {
    const keys = Object.keys(v)
    if (keys.length === 1 && keys[0] === '__b64') return new Uint8Array(Buffer.from(v.__b64, 'base64'))
    return Object.fromEntries(keys.map((k) => [k, toBytes(v[k])]))
  }
  return v
}
const fromBytes = (v) => {
  if (v instanceof Uint8Array) return { __b64: Buffer.from(v).toString('base64') }
  if (Array.isArray(v)) return v.map(fromBytes)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fromBytes(x)]))
  return v
}

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  if (c.op === 'encode') process.stdout.write(encodeFrame(toBytes(c.frame)) + '\n')
  else process.stdout.write(JSON.stringify(fromBytes(decodeLine(c.line))) + '\n')
}
