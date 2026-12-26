// THE DIGEST OF THE CODE A TURN RECORD IS MADE BY (scripts/turn-parsers-digest.mjs).
//
// cookrewd answers a resting agent's turns from what an earlier build kept
// (src/main/kept-turns.ts), unless the parsers changed in between. The digest
// is how it knows: it must move with the code, a module's imports included,
// and with nothing else.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DIAL_READERS, TURN_PARSERS, turnParsersDigest } from '../scripts/turn-parsers-digest.mjs'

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

// THE DIGEST OF THE CODE AN AGENT'S DIALS ARE READ BY (src/main/kept-dials.ts).
//
// A reading is kept beside the session file it was read from for as long as that file rests.
// It must not outlive the scan, or the reader of the harness that wrote the file.
describe('the digest of the dial readers', () => {
  it('is taken of modules that are there, and is its own', async () => {
    expect(DIAL_READERS.filter((entry) => !existsSync(path.join(root, entry)))).toEqual([])
    const digest = await turnParsersDigest(root, DIAL_READERS)
    expect(digest).toMatch(/^[0-9a-f]{40}$/)
    expect(await turnParsersDigest(root, DIAL_READERS)).toBe(digest)
    // A change to a reader does not send every kept turn record back to its transcripts.
    expect(digest).not.toBe(await turnParsersDigest(root))
  })

  it('is another without the scan, or without any harness\'s reader', async () => {
    expect(DIAL_READERS).toContain('src/main/tuning-scan.ts')
    const digest = await turnParsersDigest(root, DIAL_READERS)
    for (const reader of DIAL_READERS) {
      const without = await turnParsersDigest(root, DIAL_READERS.filter((entry) => entry !== reader))
      expect(without, reader).not.toBe(digest)
    }
  })

  it('covers the reader of every harness that has one', () => {
    const harness = readFileSync(path.join(root, 'src/main/harness.ts'), 'utf8')
    // `tuning: claudeTuning` in a harness, and the module that name is imported from.
    const named = [...harness.matchAll(/^\s*tuning: (\w+)/gm)].map((match) => match[1])
    expect(named.length).toBeGreaterThanOrEqual(3)
    const modules = named.map((name) => {
      const from = new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from '\\./([\\w-]+)'`).exec(harness)
      return from === null ? `no import of ${name}` : `src/main/${from[1]}.ts`
    })
    expect(modules.filter((module) => !DIAL_READERS.includes(module))).toEqual([])
  })
})
