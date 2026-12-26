// A MEMORY BOUNDED BY NUMBER AND BY BYTES (src/main/sized-memory.ts).

import { describe, expect, it } from 'vitest'
import { sizedMemory } from '../src/main/sized-memory'

describe('a memory bounded by number and by bytes', () => {
  it('holds what was put in, and gives it back', () => {
    const memory = sizedMemory<string>(4, 100)
    memory.put('a', 'one', 10)
    memory.put('b', 'two', 20)
    expect(memory.get('a')).toBe('one')
    expect(memory.get('b')).toBe('two')
    expect(memory.get('c')).toBeUndefined()
    expect(memory.held()).toEqual({ count: 2, bytes: 30 })
  })

  it('lets go of what was put in longest ago when it holds more than its number', () => {
    const memory = sizedMemory<number>(3, 1_000)
    for (const key of ['a', 'b', 'c', 'd']) memory.put(key, 1, 1)
    expect(memory.get('a')).toBeUndefined()
    expect(['b', 'c', 'd'].map((key) => memory.get(key))).toEqual([1, 1, 1])
    expect(memory.held()).toEqual({ count: 3, bytes: 3 })
  })

  it('lets go of as many as it takes to be within its bytes', () => {
    const memory = sizedMemory<number>(100, 100)
    memory.put('a', 1, 20)
    memory.put('b', 2, 20)
    memory.put('c', 3, 20)
    memory.put('d', 4, 20)
    memory.put('e', 5, 25)
    expect(memory.held()).toEqual({ count: 4, bytes: 85 })
    expect(memory.get('a')).toBeUndefined()
    memory.put('f', 6, 25)
    expect(memory.get('b')).toBeUndefined()
    expect(memory.get('c')).toBe(3)
    expect(memory.held()).toEqual({ count: 4, bytes: 90 })
  })

  it('holds exactly its number and exactly its bytes', () => {
    const memory = sizedMemory<number>(2, 40)
    memory.put('a', 1, 10)
    memory.put('b', 2, 10)
    expect(memory.held().count).toBe(2)
    const bytes = sizedMemory<number>(10, 40)
    for (const key of ['a', 'b', 'c', 'd']) bytes.put(key, 1, 10)
    expect(bytes.held()).toEqual({ count: 4, bytes: 40 })
  })

  it('does not keep a thing bigger than a quarter of its bytes, nor what stood under its name', () => {
    const memory = sizedMemory<string>(10, 100)
    memory.put('small', 'kept', 25)
    memory.put('other', 'kept too', 5)
    memory.put('big', 'not kept', 26)
    expect(memory.get('big')).toBeUndefined()
    expect(memory.get('small')).toBe('kept')
    memory.put('small', 'grown past the bound', 26)
    expect(memory.get('small')).toBeUndefined()
    expect(memory.held()).toEqual({ count: 1, bytes: 5 })
  })

  it('counts a thing put again under its name once, with its newer bytes', () => {
    const memory = sizedMemory<string>(10, 100)
    memory.put('a', 'first', 10)
    memory.put('a', 'second', 15)
    expect(memory.get('a')).toBe('second')
    expect(memory.held()).toEqual({ count: 1, bytes: 15 })
  })

  it('a thing put again is as new as the put: an older one goes before it', () => {
    const memory = sizedMemory<number>(2, 1_000)
    memory.put('a', 1, 1)
    memory.put('b', 2, 1)
    memory.put('a', 3, 1)
    memory.put('c', 4, 1)
    expect(memory.get('b')).toBeUndefined()
    expect(memory.get('a')).toBe(3)
  })

  it('forgets one thing with its bytes, and nothing when there is no such thing', () => {
    const memory = sizedMemory<number>(10, 100)
    memory.put('a', 1, 10)
    memory.put('b', 2, 20)
    memory.forget('a')
    memory.forget('never')
    expect(memory.get('a')).toBeUndefined()
    expect(memory.held()).toEqual({ count: 1, bytes: 20 })
  })

  it('is empty after a clear, and counts from nothing again', () => {
    const memory = sizedMemory<number>(10, 100)
    memory.put('a', 1, 10)
    memory.clear()
    expect(memory.held()).toEqual({ count: 0, bytes: 0 })
    memory.put('b', 2, 20)
    expect(memory.held()).toEqual({ count: 1, bytes: 20 })
  })
})
