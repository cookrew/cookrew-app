import { vi } from 'vitest'

/** A Duplex as the replica route uses one: writes kept, events by name, destroy closes. */
export function socketStub() {
  const writes: Buffer[] = []
  const listeners = new Map<string, Set<(value?: unknown) => void>>()
  let destroyed = false
  const emit = (name: string, value?: unknown): void => {
    for (const listener of [...(listeners.get(name) ?? [])]) listener(value)
  }
  const add = (name: string, listener: (value?: unknown) => void): void => {
    const set = listeners.get(name) ?? new Set()
    set.add(listener)
    listeners.set(name, set)
  }
  const socket = {
    writes,
    emit,
    get destroyed() {
      return destroyed
    },
    writableLength: 0,
    write: vi.fn((chunk: unknown) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'latin1'))
      return true
    }),
    destroy: vi.fn(() => {
      if (destroyed) return
      destroyed = true
      emit('close')
    }),
    on: vi.fn((name: string, listener: (value?: unknown) => void) => {
      add(name, listener)
      return socket
    }),
    once: vi.fn((name: string, listener: (value?: unknown) => void) => {
      const wrapped = (value?: unknown): void => {
        listeners.get(name)?.delete(wrapped)
        listener(value)
      }
      add(name, wrapped)
      return socket
    })
  }
  return socket
}
