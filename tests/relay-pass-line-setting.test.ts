import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  RELAY_PASS_LINE_FILE,
  RELAY_PASS_LINE_FILE_MAX,
  loadRelayPassLineSetting,
  readRelayPassLineSetting,
  relayPassLinePath
} from '../src/main/relay-pass-line-setting'

/**
 * THE SECOND LINE IS ON BY DEFAULT, AT A NODE THE REGISTRY LISTS; THE FILE
 * TURNS IT OFF OR PINS ONE NODE, AND NEVER NAMES AN ADDRESS.
 *
 * No file is "auto" (`node: null`): the line asks the registry which relays
 * there are and holds one (relay-pass-line-auto.ts). A file that is there must
 * say exactly `{"enabled": false}` (off) or `{"enabled": true, "node": "<id>"}`
 * (that node only); a file that cannot be read or says anything else is off.
 * Where a node answers is the registry's to say, with each pass
 * (relay-pass-line-cache.ts · readLinePass), so a file that names an origin of
 * its own is refused whole.
 */

describe('readRelayPassLineSetting', () => {
  it('is on in auto mode when there is no file', () => {
    expect(readRelayPassLineSetting(null)).toEqual({ on: true, node: null })
  })

  it('is off for exactly enabled:false', () => {
    expect(readRelayPassLineSetting(JSON.stringify({ enabled: false }))).toEqual({ on: false, why: 'disabled' })
  })

  it('is on for exactly enabled:true and a good node id, and carries no address', () => {
    expect(readRelayPassLineSetting(JSON.stringify({ enabled: true, node: 'hk-1' }))).toEqual({ on: true, node: 'hk-1' })
  })

  it.each([
    ['enabled:false', { enabled: false, node: 'hk-1' }, 'disabled'],
    ['enabled missing', { node: 'hk-1' }, 'disabled'],
    ['enabled as a string', { enabled: 'true', node: 'hk-1' }, 'disabled'],
    ['enabled as 1', { enabled: 1, node: 'hk-1' }, 'disabled'],
    ['no node', { enabled: true }, 'bad_node'],
    ['a node with a dot', { enabled: true, node: 'hk-1.evil.example' }, 'bad_node'],
    ['an uppercase node', { enabled: true, node: 'HK-1' }, 'bad_node'],
    ['a node of 64 characters', { enabled: true, node: 'a'.repeat(64) }, 'bad_node'],
    ['a node that is not a string', { enabled: true, node: 7 }, 'bad_node'],
    // An address is never taken from the file: naming one is refused whole, not ignored.
    ['an origin of its own', { enabled: true, node: 'hk-1', origin: 'https://evil.example' }, 'unknown_field'],
    ['any other field', { enabled: true, node: 'hk-1', extra: 1 }, 'unknown_field']
  ])('is off for %s', (_why, value, why) => {
    expect(readRelayPassLineSetting(JSON.stringify(value))).toEqual({ on: false, why })
  })

  it.each([
    ['not json', '{enabled: true'],
    ['an array', '[true, "hk-1"]'],
    ['a number', '7'],
    ['null', 'null']
  ])('is off for %s', (_why, raw) => {
    expect(readRelayPassLineSetting(raw)).toEqual({ on: false, why: 'malformed' })
  })

  it('is off for a file larger than any setting needs', () => {
    const big = JSON.stringify({ enabled: true, node: 'hk-1' }) + ' '.repeat(RELAY_PASS_LINE_FILE_MAX)
    expect(readRelayPassLineSetting(big)).toEqual({ on: false, why: 'malformed' })
  })
})

describe('loadRelayPassLineSetting', () => {
  it('lives in ~/.cookrew under its own name', () => {
    expect(relayPassLinePath('/home/x')).toBe(path.join('/home/x', '.cookrew', RELAY_PASS_LINE_FILE))
  })

  it('reads the file when there is one, and is auto when there is not', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'relay-pass-line-setting-'))
    try {
      const file = path.join(dir, RELAY_PASS_LINE_FILE)
      expect(loadRelayPassLineSetting(file)).toEqual({ on: true, node: null })
      writeFileSync(file, JSON.stringify({ enabled: true, node: 'tyo-1' }))
      expect(loadRelayPassLineSetting(file)).toEqual({ on: true, node: 'tyo-1' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('is off, not thrown, when the file cannot be read', () => {
    const failing = (): string => {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    }
    expect(loadRelayPassLineSetting('/nowhere', failing)).toEqual({ on: false, why: 'unreadable' })
  })
})
