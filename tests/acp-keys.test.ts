// The ACP host's stdin reader (cli/host/keys.mjs). 2026-12-19 21:25 a prompt
// reached Alma as "[?1016;2$y[?62;1;6同样地…": the herdr client's DECRQM and
// DA1 answers, typed into the box because the old reader took ESC for Esc.

import { describe, expect, it } from 'vitest'
import { KeyReader, stripReplyRemnants, type KeyEvent } from '../cli/host/keys.mjs'

const typed = (events: KeyEvent[]): string =>
  events.map((e) => (e.t === 'key' ? e.key : e.t === 'paste' ? e.text : '')).join('')

describe('KeyReader', () => {
  it('reads DECRPM and DA answers as sequences, never typed letters', () => {
    const r = new KeyReader()
    const events = r.feed('\x1b[?1016;2$y\x1b[?62;1;6;22c同样')
    expect(events.filter((e) => e.t === 'seq').map((e) => (e as { seq: string }).seq)).toEqual(['\x1b[?1016;2$y', '\x1b[?62;1;6;22c'])
    expect(typed(events)).toBe('同样')
    expect(events.some((e) => e.t === 'key' && e.key === '\x1b')).toBe(false)
  })

  it('also drops secondary DA, OSC colour, XTVERSION and kitty answers', () => {
    const r = new KeyReader()
    const events = r.feed('\x1b[>1;10;0c\x1b]11;rgb:1414/1111/0a0a\x07\x1bP>|libghostty 1.2\x1b\\\x1b_Gi=31;OK\x1b\\hi')
    expect(typed(events)).toBe('hi')
  })

  it('holds a reply cut across reads and joins it with the next', () => {
    const r = new KeyReader()
    expect(r.feed('ab\x1b')).toEqual([{ t: 'key', key: 'a' }, { t: 'key', key: 'b' }])
    expect(r.holding).toBe(true)
    expect(r.feed('[?1016;2')).toEqual([])
    const events = r.feed('$yc')
    expect(events).toEqual([{ t: 'seq', seq: '\x1b[?1016;2$y' }, { t: 'key', key: 'c' }])
  })

  it('a cut reply that never finishes is dropped; a lone ESC is still the Esc key', () => {
    const r = new KeyReader()
    r.feed('\x1b[?62;1;6')
    expect(r.flush()).toEqual([])
    r.feed('\x1b')
    expect(r.flush()).toEqual([{ t: 'key', key: '\x1b' }])
  })

  it('arrow keys stay sequences; Alt+key is Esc then the key', () => {
    const r = new KeyReader()
    expect(r.feed('\x1b[A\x1bOB')).toEqual([{ t: 'seq', seq: '\x1b[A' }, { t: 'seq', seq: '\x1bOB' }])
    expect(r.feed('\x1bx')).toEqual([{ t: 'key', key: '\x1b' }, { t: 'key', key: 'x' }])
  })

  it('a paste is text, newlines kept, its close marker found across reads', () => {
    const r = new KeyReader()
    const a = r.feed('\x1b[200~one\r\ntwo\x1b[20')
    expect(typed(a)).toBe('one\ntwo')
    const b = r.feed('1~\r')
    expect(b).toEqual([{ t: 'key', key: '\r' }])
    expect(r.pasting).toBe(false)
  })

  it('ESC bytes inside a paste are pasted text, a reply inside it too', () => {
    const r = new KeyReader()
    expect(typed(r.feed('\x1b[200~a\x1b[?1016;2$yb\x1b[201~'))).toBe('a\x1b[?1016;2$yb')
  })
})

describe('stripReplyRemnants', () => {
  it('takes answers whose ESC was lost off the head of a prompt', () => {
    expect(stripReplyRemnants('[?1016;2$y[?62;1;6同样地用h.264优化远程浏览器')).toBe('同样地用h.264优化远程浏览器')
    expect(stripReplyRemnants('[?62;1;6;22chello')).toBe('hello')
    expect(stripReplyRemnants('[>1;10;0chello')).toBe('hello')
  })

  it('leaves prompts that merely open with a bracket', () => {
    for (const text of ['[1] fix this', '[link](x)', '[?] what is this', 'see [?1016;2$y] in the log', '[?1016] mode']) {
      expect(stripReplyRemnants(text)).toBe(text)
    }
  })
})
