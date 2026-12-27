import { describe, expect, it } from 'vitest'
import { splitCommand as boardSplit } from '../note-site/board.mjs'
import { splitCommand as fiveSplit } from '../note-site/five.mjs'
import { splitCommand as swarmSplit } from '../note-site/swarm.mjs'

/**
 * "NAME: REST", SPLIT AT THE FIRST COLON (board.mjs, five.mjs, swarm.mjs).
 *
 * The three were one pattern, kept here as what the answers are held to; its
 * time grew with the square of the letters given, theirs grows with the letters.
 */

type Split = (value: unknown) => { name: string; rest: string } | null
const pattern = (longest: number): Split => (value) => {
  const m = new RegExp(`^\\s*([^:：\\n]{1,${longest}}?)\\s*[:：]\\s*([\\s\\S]*)$`).exec(String(value))
  return m && m[1].trim() ? { name: m[1].trim(), rest: m[2].trim() } : null
}

const SPLITS: [string, Split, number][] = [
  ['the board', boardSplit as Split, 32],
  ['five', fiveSplit as Split, 40],
  ['swarm', swarmSplit as Split, 40]
]

const WORDS = [
  'Atlas: done tests pass: 12/12',
  '版本经理：follow',
  'no colon here',
  '',
  ':',
  ' : rest',
  '   Atlas   :   move H8   ',
  '\nAtlas\n: move',
  'A\nB: x',
  'Atlas:',
  'Atlas:\n\nsecond line: with a colon',
  '@ann: say plan: take K10',
  'a\rb: carriage return in a name',
  '\t tabbed \t：fullwidth colon',
  `${'n'.repeat(32)}: at the board's longest`,
  `${'n'.repeat(33)}: one past it`,
  `${'n'.repeat(40)}: at a table's longest`,
  `${'n'.repeat(41)}: one past it`,
  `${' '.repeat(50)}${'n'.repeat(32)}${' '.repeat(50)}: spaces around do not count`,
  `${'n'.repeat(20)} ${'n'.repeat(20)}: a space inside counts`,
  '：：two colons',
  'name :: rest',
  '   \n  : only spaces before',
  'x'.repeat(200),
  ' '.repeat(200)
]

describe.each(SPLITS)('%s splits a command', (_name, split, longest) => {
  it('as the pattern did, for names, spaces, lines and both colons', () => {
    for (const words of WORDS) expect(split(words), JSON.stringify(words)).toEqual(pattern(longest)(words))
    for (const other of [null, undefined, 5, { toString: () => 'Moss: from an object' }]) expect(split(other)).toEqual(pattern(longest)(other))
  })

  it('in the time of its letters, with no colon in thousands of spaces', () => {
    const began = performance.now()
    expect(split(' '.repeat(3_000))).toBeNull()
    expect(split(`${' '.repeat(3_000)}x`)).toBeNull()
    // Many times what it takes here; the pattern took most of a second.
    expect(performance.now() - began).toBeLessThan(200)
  })
})
