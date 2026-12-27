import { randomBytes } from 'node:crypto'
import { constants, gunzipSync, inflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createEventGzip } from '../src/main/event-gzip'

/** The live view's stream inside a seal (event-gzip.ts), against Node's own reader; Go's is inflate_stream_test.go. */
describe('a gzip stream made an event at a time', () => {
  const picture = randomBytes(90_000).toString('base64')
  const events: ['stored' | 'picture', string][] = [
    ['stored', ':ok\n\n'], ['picture', picture], ['stored', 'words, 词, '.repeat(20_000)], ['stored', ''], ['picture', picture], ['stored', 'x'.repeat(65_535)], ['picture', 'the last']
  ]

  it('is one whole gzip of what was sent, its sums right', () => {
    const gzip = createEventGzip()
    const pieces = events.map(([how, text]) => gzip[how](text))
    const all = events.map(([, text]) => text).join('')
    expect(gunzipSync(Buffer.concat([gzip.head, ...pieces, gzip.end()])).toString()).toBe(all)
    const other = createEventGzip()
    other.stored('something else')
    expect(() => gunzipSync(Buffer.concat([gzip.head, ...pieces, other.end()]))).toThrow(/check|length/)
  })

  it('has each event a piece of its own, read with nothing before it or behind it', () => {
    const gzip = createEventGzip()
    for (const [how, text] of events) expect(inflateRawSync(gzip[how](text), { finishFlush: constants.Z_SYNC_FLUSH }).toString()).toBe(text)
  })

  it('stores words by their length alone, and packs a picture to three quarters', () => {
    const gzip = createEventGzip()
    expect(gzip.stored('a'.repeat(300)).length).toBe(310)
    expect(gzip.stored(randomBytes(150).toString('hex')).length).toBe(310)
    expect(gzip.stored('a'.repeat(65_536)).length).toBe(65_536 + 15)
    expect(gzip.picture(picture).length / picture.length).toBeLessThan(0.77)
  })
})
