/**
 * Text gzip cannot shrink much, the same on every run: `length` characters
 * drawn from `size` code points starting at `from` (mulberry32, seeded).
 */
export function noise(length: number, seed = 1, from = 97, size = 26): string {
  let state = seed >>> 0
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const codes = new Uint16Array(length)
  for (let n = 0; n < length; n += 1) codes[n] = from + Math.floor(next() * size)
  let out = ''
  for (let at = 0; at < length; at += 8192) out += String.fromCharCode(...codes.subarray(at, at + 8192))
  return out
}
