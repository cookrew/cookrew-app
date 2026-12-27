import { vi } from 'vitest'

/**
 * Fake timers with `performance` among them. vitest leaves it out: under its own
 * fake timers a minute goes by for setTimeout and Date, and not a millisecond
 * for whoever reads performance.now() (stream-pace.ts), who then runs on two
 * clocks at once and passes or fails by how busy the machine is.
 */
export const useOneClock = (): void =>
  void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date', 'performance'] })
