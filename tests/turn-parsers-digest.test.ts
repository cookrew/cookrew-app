// THE DIGEST OF THE CODE A TURN RECORD IS MADE BY (scripts/turn-parsers-digest.mjs).
//
// cookrewd answers a resting agent's turns from what an earlier build kept
// (src/main/kept-turns.ts), unless the parsers changed in between. The digest
// is how it knows: it must move with the code, a module's imports included,
// and with nothing else.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TURN_PARSERS, turnParsersDigest } from '../scripts/turn-parsers-digest.mjs'

const root = path.join(__dirname, '..')
const made: string[] = []

/** A made-up repository inside this one, so esbuild is found the way the build finds it. */
function repo(files: Record<string, string>): string {
  mkdirSync(path.join(root, 'out'), { recursive: true })
  const dir = mkdtempSync(path.join(root, 'out', 'turn-parsers-test-'))
  made.push(dir)
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text)
  return dir
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('the digest of the turn parsers', () => {
  const helper = 'export const cap = (text: string): string => text.slice(0, 4000)\n'
  const parser = "import { cap } from './helper'\nexport function reply(text: string): string {\n  return cap(text)\n}\n"

  it('is the same for the same code, whatever is written around it', async () => {
    const plain = await turnParsersDigest(repo({ 'parser.ts': parser, 'helper.ts': helper }), ['parser.ts'])
    const noted = await turnParsersDigest(
      repo({
        'parser.ts': `// What a reply says.\n\n${parser.replace('  return', '  // Never longer than a card shows.\n      return')}`,
        'helper.ts': `/** The cap. */\n${helper}`
      }),
      ['parser.ts']
    )
    expect(plain).toMatch(/^[0-9a-f]{40}$/)
    expect(noted).toBe(plain)
  })

  it('is another when the code is, in the module or in one it imports', async () => {
    const plain = await turnParsersDigest(repo({ 'parser.ts': parser, 'helper.ts': helper }), ['parser.ts'])
    const trimmed = await turnParsersDigest(repo({ 'parser.ts': parser.replace('cap(text)', 'cap(text.trim())'), 'helper.ts': helper }), ['parser.ts'])
    const shorter = await turnParsersDigest(repo({ 'parser.ts': parser, 'helper.ts': helper.replace('4000', '2000') }), ['parser.ts'])
    expect(new Set([plain, trimmed, shorter]).size).toBe(3)
  })

  it('is taken of modules that are there', async () => {
    expect(TURN_PARSERS.filter((entry) => !existsSync(path.join(root, entry)))).toEqual([])
    const digest = await turnParsersDigest(root)
    expect(digest).toMatch(/^[0-9a-f]{40}$/)
    expect(await turnParsersDigest(root)).toBe(digest)
  })

  // A kept document (src/main/kept-documents.ts) carries a count of the file's lines and the
  // last block's span beside the parser's state: made another way, it must not be gone on from.
  it('is another without what a kept document counts beside the parser', async () => {
    const digest = await turnParsersDigest(root)
    for (const counted of ['src/main/trace-lines.ts', 'src/main/trace-span.ts']) {
      expect(TURN_PARSERS).toContain(counted)
      const without = await turnParsersDigest(root, TURN_PARSERS.filter((entry) => entry !== counted))
      expect(without, counted).not.toBe(digest)
    }
  })
})
