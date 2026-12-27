/**
 * WHAT IS READ OF ANOTHER MACHINE'S ANSWER, BOUNDED BY WHAT WAS ASKED FOR. That machine may be hostile
 * (a sandbox, a computer somebody else sits at, a far end that has proved nothing yet), an answer of a
 * few KB on the line can inflate to tens of MB (main/road-inflate.ts), and parsing holds the one thread
 * every agent's output waits on: 64 MB of short lists held it 2.6 s, 2 MB hold it about 20 ms. So each
 * reader says how much its answer can be, counted as it is read, plain or compressed alike, its length
 * stated or not. What the road only hands on to a page keeps the road's own bound.
 *
 * Runs wherever fetch does: no Node Buffer.
 */

/** The body, up to `max` bytes; null past it, read no further than that. */
export async function boundedBody(response: Response, max: number): Promise<Uint8Array | null> {
  // Let go of, and never waited for: one half of a cloned answer says it is let go only when both are.
  const said = Number(response.headers.get('content-length'))
  if (Number.isFinite(said) && said > max) {
    void response.body?.cancel().catch(() => undefined)
    return null
  }
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      void reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  const whole = new Uint8Array(size)
  chunks.reduce((at, chunk) => (whole.set(chunk, at), at + chunk.byteLength), 0)
  return whole
}

/** The same as text. */
export async function boundedText(response: Response, max: number): Promise<string | null> {
  const body = await boundedBody(response, max)
  return body === null ? null : new TextDecoder().decode(body)
}

/** The answer's JSON; null when it is longer than `max` bytes, cut short, or not JSON. */
export async function boundedJson(response: Response, max: number): Promise<unknown | null> {
  try {
    const text = await boundedText(response, max)
    return text === null ? null : (JSON.parse(text) as unknown)
  } catch {
    return null
  }
}
