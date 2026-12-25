// A launch sweep asked the disk the same few things for every card of a
// workspace: 170 cards, 131 ms in one hold of the thread on the live daemon.
// Inside one stretch a thing is asked once; outside one nothing is kept, so a
// caller that changes a folder and asks again is told the truth.
import { describe, expect, it } from 'vitest'
import { inOneStretch, oncePerStretch } from '../src/main/one-stretch'

/** An asker that says what it was asked, and answers with `answer`. */
function asker<T>(answer: (key: string) => T): { ask: (key: string) => T; asked: () => readonly string[] } {
  let asked: readonly string[] = []
  const ask = oncePerStretch(
    (key: string): T => {
      asked = [...asked, key]
      return answer(key)
    },
    (key) => key
  )
  return { ask, asked: () => asked }
}

describe('oncePerStretch', () => {
  it('asks every time outside a stretch: nothing is kept between two calls', () => {
    const { ask, asked } = asker((key) => key.length)
    expect([ask('a'), ask('a'), ask('a')]).toEqual([1, 1, 1])
    expect(asked()).toEqual(['a', 'a', 'a'])
  })

  it('asks once in a stretch for the same key, and for each key by itself', () => {
    const { ask, asked } = asker((key) => key.toUpperCase())
    const said = inOneStretch(() => [ask('a'), ask('b'), ask('a'), ask('a'), ask('b')])
    expect(said).toEqual(['A', 'B', 'A', 'A', 'B'])
    expect(asked()).toEqual(['a', 'b'])
  })

  it('keeps an answer that is null, undefined or false as the answer it is', () => {
    const empty: Record<string, null | undefined | false> = { none: null, unset: undefined, no: false }
    const { ask, asked } = asker((key) => empty[key])
    const said = inOneStretch(() => [ask('none'), ask('none'), ask('unset'), ask('unset'), ask('no'), ask('no')])
    expect(said).toEqual([null, null, undefined, undefined, false, false])
    expect(asked()).toEqual(['none', 'unset', 'no'])
  })

  it('keeps each asker\'s answers apart, whatever their keys', () => {
    const length = asker((key) => key.length)
    const upper = asker((key) => key.toUpperCase())
    const said = inOneStretch(() => [length.ask('same'), upper.ask('same'), length.ask('same'), upper.ask('same')])
    expect(said).toEqual([4, 'SAME', 4, 'SAME'])
    expect(length.asked()).toEqual(['same'])
    expect(upper.asked()).toEqual(['same'])
  })

  it('takes several arguments under one key: the same ones are one ask', () => {
    let asks = 0
    const joined = oncePerStretch(
      (word: string, folder: string, searchPath: string): string => {
        asks += 1
        return [word, folder, searchPath].join(' ')
      },
      (word, folder, searchPath) => `${word}\0${folder}\0${searchPath}`
    )
    const said = inOneStretch(() => [joined('tool', '/a', '/bin'), joined('tool', '/a', '/bin'), joined('tool', '/b', '/bin')])
    expect(said).toEqual(['tool /a /bin', 'tool /a /bin', 'tool /b /bin'])
    expect(asks).toBe(2)
  })

  it('does not keep an ask that threw: the next one asks again', () => {
    let asks = 0
    const flaky = oncePerStretch(
      (key: string): string => {
        asks += 1
        if (asks === 1) throw new Error('not now')
        return key
      },
      (key) => key
    )
    inOneStretch(() => {
      expect(() => flaky('a')).toThrow('not now')
      expect(flaky('a')).toBe('a')
      expect(flaky('a')).toBe('a')
    })
    expect(asks).toBe(2)
  })
})

describe('inOneStretch', () => {
  it('gives back what run returns', () => {
    expect(inOneStretch(() => 7)).toBe(7)
  })

  it('is over when run returns: the next ask goes out again, and so does the next stretch', () => {
    const { ask, asked } = asker((key) => key)
    inOneStretch(() => [ask('a'), ask('a')])
    ask('a')
    inOneStretch(() => [ask('a'), ask('a')])
    expect(asked()).toEqual(['a', 'a', 'a'])
  })

  it('is over when run throws', () => {
    const { ask, asked } = asker((key) => key)
    expect(() =>
      inOneStretch(() => {
        ask('a')
        throw new Error('stop')
      })
    ).toThrow('stop')
    expect([ask('a'), ask('a')]).toEqual(['a', 'a'])
    expect(asked()).toEqual(['a', 'a', 'a'])
  })

  it('inside another is the outer one\'s: it starts none and ends none', () => {
    const { ask, asked } = asker((key) => key)
    inOneStretch(() => {
      ask('a')
      inOneStretch(() => [ask('a'), ask('b')])
      ask('a')
      ask('b')
    })
    expect(asked()).toEqual(['a', 'b'])
  })

  it('does not reach what run leaves for later: that asks for itself', async () => {
    const { ask, asked } = asker((key) => key)
    const later = inOneStretch(async () => {
      ask('a')
      ask('a')
      await Promise.resolve()
      return [ask('a'), ask('a')]
    })
    expect(asked()).toEqual(['a'])
    expect(await later).toEqual(['a', 'a'])
    expect(asked()).toEqual(['a', 'a', 'a'])
  })
})
