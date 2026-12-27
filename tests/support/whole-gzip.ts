import http from 'node:http'
import { gunzipSync } from 'node:zlib'

/** One answer asked for with gzip, read to its end, as text. A gzip that was cut is refused, not read as far as it goes. */
export async function wholeGzip(url: string, headers: Record<string, string>): Promise<string> {
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    http.get(url, { headers: { ...headers, 'accept-encoding': 'gzip' } }, resolve).on('error', reject)
  })
  if (response.headers['content-encoding'] !== 'gzip') throw new Error(`not compressed: ${response.statusCode}`)
  const parts: Buffer[] = []
  for await (const part of response) parts.push(part as Buffer)
  return gunzipSync(Buffer.concat(parts)).toString()
}
