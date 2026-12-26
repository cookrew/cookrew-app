import { describe, expect, it } from 'vitest'
import { newestTold } from '../src/main/newest-told'

/** A telling the test ends by hand: what was told, how many ran at once, and each one's end. */
function tellings() {
  const told: string[] = []
  const ends: Array<{ words: string; end: () => void; fail: () => void }> = []
  let running = 0
  let most = 0
  const tell = (words: string): Promise<void> => {
    told.push(words)
    running += 1
    most = Math.max(most, running)
    return new Promise<void>((resolve, reject) => {
      ends.push({
        words,
        end: () => {
          running -= 1
          resolve()
        },
        fail: () => {
          running -= 1
          reject(new Error('the other side is gone'))
        }
      })
    })
  }
  const endOf = (words: string): { end: () => void; fail: () => void } => {
    const found = ends.find((one) => one.words === words)
    if (!found) throw new Error(`nothing told ${words} yet`)
    return found
  }
  return { tell, told, endOf, most: () => most }
}

/** Every promise callback due now has run. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()
}

describe('newestTold: one telling at a time, the newest words last', () => {
  it('tells nothing inside the turn that asked', async () => {
    const { tell, told, endOf } = tellings()
    const ask = newestTold(tell)
    const done = ask('first')
    expect(told).toEqual([])
    await settled()
    expect(told).toEqual(['first'])
    endOf('first').end()
    await done
  })

  it('asked again while one runs: the newest words after it, once, and never the ones between', async () => {
    const { tell, told, endOf, most } = tellings()
    const ask = newestTold(tell)
    const first = ask('first')
    await settled()
    const second = ask('second')
    const third = ask('third')
    await settled()
    expect(told).toEqual(['first'])

    endOf('first').end()
    await settled()
    expect(told).toEqual(['first', 'third'])

    let over = false
    void Promise.all([first, second, third]).then(() => {
      over = true
    })
    await settled()
    expect(over).toBe(false)

    endOf('third').end()
    await settled()
    expect(over).toBe(true)
    expect(told).toEqual(['first', 'third'])
    expect(most()).toBe(1)
  })

  it('words asked for before the first telling started take its place', async () => {
    const { tell, told, endOf } = tellings()
    const ask = newestTold(tell)
    void ask('first')
    const done = ask('second')
    await settled()
    expect(told).toEqual(['second'])
    endOf('second').end()
    await done
    expect(told).toEqual(['second'])
  })

  it('a telling that fails is dropped: the promise resolves and the next words are told', async () => {
    const { tell, told, endOf } = tellings()
    const ask = newestTold(tell)
    const first = ask('first')
    await settled()
    const second = ask('second')
    endOf('first').fail()
    await settled()
    expect(told).toEqual(['first', 'second'])
    endOf('second').fail()
    await expect(first).resolves.toBeUndefined()
    await expect(second).resolves.toBeUndefined()

    const third = ask('third')
    await settled()
    expect(told).toEqual(['first', 'second', 'third'])
    endOf('third').end()
    await third
  })

  it('a telling that throws before it answers a promise is dropped the same way', async () => {
    const told: string[] = []
    const ask = newestTold((words: string): Promise<void> => {
      told.push(words)
      if (words === 'broken') throw new Error('thrown in the telling itself')
      return Promise.resolve()
    })
    await expect(ask('broken')).resolves.toBeUndefined()
    await ask('whole')
    expect(told).toEqual(['broken', 'whole'])
  })

  it('words asked for the moment the last telling is over are told', async () => {
    const { tell, told, endOf } = tellings()
    const ask = newestTold(tell)
    const first = ask('first')
    let second: Promise<void> | null = null
    void first.then(() => {
      second = ask('second')
    })
    await settled()
    endOf('first').end()
    await settled()
    expect(told).toEqual(['first', 'second'])
    expect(second).not.toBe(first)
    endOf('second').end()
    await second
  })

  it('words asked for as the last telling ends are told by the same run', async () => {
    const { tell, told, endOf } = tellings()
    const ask = newestTold(tell)
    const first = ask('first')
    await settled()
    endOf('first').end()
    // Its end is known to nobody yet: the telling still counts as running.
    const second = ask('second')
    expect(second).toBe(first)
    await settled()
    expect(told).toEqual(['first', 'second'])
    endOf('second').end()
    await second
  })

  it('each one made keeps its own words apart', async () => {
    const one = tellings()
    const other = tellings()
    const askOne = newestTold(one.tell)
    const askOther = newestTold(other.tell)
    void askOne('a')
    void askOther('b')
    await settled()
    expect(one.told).toEqual(['a'])
    expect(other.told).toEqual(['b'])
    one.endOf('a').end()
    other.endOf('b').end()
  })
})
