import { describe, expect, it } from 'vitest'
import { citedNames, citeIndex } from '../src/main/storage-gc-cite'
import { markSweepStarted, sweepDue } from '../src/main/storage-gc-cadence'

const byIncludes = (text: string, names: string[]): string[] =>
  [...new Set(names)].filter((name) => text.includes(name)).sort()
const byIndex = (text: string, names: string[]): string[] =>
  citedNames(text, citeIndex(names), new Set(names)).sort()

describe('citedNames — the one-pass search answers exactly what includes does', () => {
  it('finds names anywhere, at the very start and the very end', () => {
    const names = ['shot-1.png', 'a.md', '6199.jpg', 'missing.pdf', '浙大病历.jpg']
    const text = 'shot-1.png then /attachments/浙大病历.jpg and ~/x/6199.jpg ends with a.md'
    expect(byIndex(text, names)).toEqual(byIncludes(text, names))
    expect(byIndex(text, names)).not.toContain('missing.pdf')
  })

  it('keeps short names and names of different lengths sharing a prefix', () => {
    const names = ['x', 'ab', 'abcd', 'abcde.png', 'abcdef.png', 'bcde']
    for (const text of ['abcde.png', 'abcdef.png', 'zzabcdzz', 'x', 'nothing here', '']) {
      expect(byIndex(text, names)).toEqual(byIncludes(text, names))
    }
  })

  it('matches includes on random texts and names', () => {
    let seed = 7
    const rand = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
      return seed % n
    }
    const alphabet = 'ab.-1é漢'
    const word = (len: number): string => Array.from({ length: len }, () => alphabet[rand(alphabet.length)]).join('')
    for (let round = 0; round < 200; round += 1) {
      const names = Array.from({ length: 1 + rand(12) }, () => word(1 + rand(9)))
      const text = word(rand(400))
      expect(byIndex(text, names)).toEqual(byIncludes(text, names))
    }
  })

  it('reports only names still pending', () => {
    const names = ['one.png', 'two.png']
    expect(citedNames('one.png two.png', citeIndex(names), new Set(['two.png']))).toEqual(['two.png'])
  })

  it('stays linear: 400 names over 8 MB in well under a second', () => {
    const names = Array.from({ length: 400 }, (_, i) => `attachment-${i}-c874831653.png`)
    const text = 'x'.repeat(8 * 1024 * 1024) + names[399]
    const started = performance.now()
    expect(citedNames(text, citeIndex(names), new Set(names))).toEqual([names[399]])
    expect(performance.now() - started).toBeLessThan(1000)
  })
})

describe('sweep cadence — once a day, not once a launch', () => {
  const DAY = 24 * 60 * 60 * 1000
  const stamp = (text: string | null) => ({
    read: () => {
      if (text === null) throw new Error('ENOENT')
      return text
    }
  })

  it('is due with no stamp, an unreadable stamp, or a future one', () => {
    expect(sweepDue('s', 10 * DAY, DAY, stamp(null))).toBe(true)
    expect(sweepDue('s', 10 * DAY, DAY, stamp('garbage'))).toBe(true)
    expect(sweepDue('s', 10 * DAY, DAY, stamp(String(11 * DAY)))).toBe(true)
  })

  it('is not due within a day of the last start, and due after', () => {
    expect(sweepDue('s', 10 * DAY, DAY, stamp(String(10 * DAY - 60_000)))).toBe(false)
    expect(sweepDue('s', 10 * DAY, DAY, stamp(String(9 * DAY)))).toBe(true)
  })

  it('records the start time, and a failed write does not throw', () => {
    const written: string[] = []
    markSweepStarted('s', 42, { write: (_file, text) => written.push(text) })
    expect(written).toEqual(['42\n'])
    expect(() =>
      markSweepStarted('s', 42, {
        write: () => {
          throw new Error('EROFS')
        }
      })
    ).not.toThrow()
  })
})
