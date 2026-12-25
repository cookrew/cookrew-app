import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ticketOpensIn, ticketOpensOf } from '../src/main/ticket-opens'
import { ticketHtml } from '../note-site/host-kit.mjs'

const TABLE = `https://cookrew.dev/app/table#0a1b2c3d-1111-4222-8333-444455556666/${'ab'.repeat(32)}`

describe('the table a ticket names, read where it is published', () => {
  it('reads the address the host kit writes into a ticket', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ticket-'))
    const file = path.join(dir, 'ticket.html')
    const page = ticketHtml(TABLE, 'Dice')
    writeFileSync(file, page)
    expect(ticketOpensOf(file, 'ticket.html', Buffer.byteLength(page))).toBe(TABLE)
  })

  it('takes only a table of the site, near the start of a small HTML page', () => {
    const meta = (to: string): string => `<!doctype html><meta name="cookrew-opens" content="${to}">`
    expect(ticketOpensIn(meta(TABLE))).toBe(TABLE)
    for (const to of [
      TABLE.replace('cookrew.dev', 'example.com'),
      TABLE.replace('https:', 'http:'),
      TABLE.replace('/app/table', '/app/note'),
      `${TABLE}&x=1`,
      'https://cookrew.dev.evil.example/app/table#0a1b2c3d-1111-4222-8333-444455556666/abcdef012345',
    ]) {
      expect(ticketOpensIn(meta(to))).toBeUndefined()
    }
    expect(ticketOpensIn(' '.repeat(4096) + meta(TABLE))).toBeUndefined()
    const dir = mkdtempSync(path.join(tmpdir(), 'ticket-'))
    const file = path.join(dir, 'page')
    writeFileSync(file, meta(TABLE))
    expect(ticketOpensOf(file, 'notes.txt', 100)).toBeUndefined()
    expect(ticketOpensOf(file, 'big.html', 17 << 10)).toBeUndefined()
    expect(ticketOpensOf(path.join(dir, 'gone.html'), 'gone.html', 100)).toBeUndefined()
  })
})
