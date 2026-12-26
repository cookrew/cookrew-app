/**
 * WERIFT, LOADED WHEN THE FIRST CALL NEEDS IT.
 *
 * Its modules, and the X.509 library under them, took 30 ms of every start to
 * load (a profile of the start, 2026-12-26), and a start answers no call. The
 * first offer loads them instead, once, beside the seconds its own gathering
 * takes. Nothing in the daemon imports werift's values any other way
 * (tests/werift-lazy.test.ts): one such import loads it at the start again.
 */
let loading: Promise<typeof import('werift')> | null = null

export function werift(): Promise<typeof import('werift')> {
  loading ??= import('werift')
  return loading
}
