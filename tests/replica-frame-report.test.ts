// A FRAME THE PAGE PUT IN, JUDGED FROM THE PAGE'S OWN REPORT (main/replica/closed-root-guard.ts · framesProven).
// The recorder's observer (before rrweb's) names each inserted iframe: its src (resolved), srcdoc, sandbox. The Mac
// seals unless every one is a DIFFERENT origin over http(s), with no srcdoc and no sandbox without allow-same-origin.
// A load whose contentWindow.location is readable (same-origin) is a seal too. No getFrameOwner anywhere.
import { describe, expect, it } from 'vitest'
import { framesProven, type FrameReport } from '../src/main/replica/closed-root-guard'

const TOP = 'http://127.0.0.1:8080'

describe('a frame the page inserted', () => {
  it('a different http(s) origin, no srcdoc, no sandbox: proven', () => {
    expect(framesProven([{ token: 'f1', src: 'http://localhost:8080/inner' }], TOP)).toBe(true)
    expect(framesProven([{ token: 'f1', src: 'https://pay.example/x' }, { token: 'f2', src: 'http://other.example/' }], TOP)).toBe(true)
    expect(framesProven([], TOP)).toBe(true)
  })

  it('the same origin, or one that cannot be told apart, seals', () => {
    for (const src of [
      'http://127.0.0.1:8080/inner',
      '/inner',
      'inner.html',
      '#top',
      '',
      'about:blank',
      'about:srcdoc',
      'data:text/html,<p>x</p>',
      'blob:http://127.0.0.1:8080/1',
      'javascript:void 0',
      'not a url',
      '//127.0.0.1:8080/x'
    ]) {
      expect(framesProven([{ token: 'f1', src }], TOP), src).toBe(false)
    }
  })

  it('a missing src (or one that does not parse to an origin) seals', () => {
    expect(framesProven([{ token: 'f1' }], TOP)).toBe(false)
    expect(framesProven([{ token: 'f1', src: null }], TOP)).toBe(false)
    // A malformed report is not knowing.
    expect(framesProven([{} as FrameReport], TOP)).toBe(false)
  })

  it('srcdoc seals, whatever the src', () => {
    expect(framesProven([{ token: 'f1', src: 'https://pay.example/', srcdoc: '<p>x</p>' }], TOP)).toBe(false)
  })

  it('a sandbox without allow-same-origin seals; with it, a different origin is proven', () => {
    expect(framesProven([{ token: 'f1', src: 'https://pay.example/', sandbox: '' }], TOP)).toBe(false)
    expect(framesProven([{ token: 'f1', src: 'https://pay.example/', sandbox: 'allow-scripts' }], TOP)).toBe(false)
    expect(framesProven([{ token: 'f1', src: 'https://pay.example/', sandbox: 'allow-scripts allow-same-origin' }], TOP)).toBe(true)
  })

  it('a frame whose location the page could read at load (same-origin) seals', () => {
    expect(framesProven([{ token: 'f1', src: 'https://pay.example/', readable: true }], TOP)).toBe(false)
    expect(framesProven([{ token: 'f1', src: 'https://pay.example/', readable: false }], TOP)).toBe(true)
  })

  it('a src changed later to a non-different origin seals (the report of the change)', () => {
    expect(framesProven([{ token: 'f1', src: 'http://127.0.0.1:8080/later' }], TOP)).toBe(false)
  })
})
