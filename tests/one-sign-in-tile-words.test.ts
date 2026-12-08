import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SEALED_ONLY_COPY, SEALED_ONLY_TILE } from '../src/renderer/src/account-pair-client'
import { pairingBanner, standingOf } from '../src/renderer/src/console/console-devices'

/**
 * A MACHINE'S TILE SAYS ONE SHORT LINE (QA 2026-12-04, phone-5a): the sealed-only sentence filled
 * the laptop's screen and spilled over its name. The banner above already carries the whole
 * sentence and the "Pair this device" button, so the tile says what it is in a few words, and
 * any other reason is clamped inside the frame (zoom.css · .zv-om-say-text; MyGo: machineSay).
 */

const row = { id: '44444444-4444-4444-8444-444444444444', name: 'Studio Mac', online: true, lastSeenAt: 1, appVersion: '9.9.9' } as unknown as Parameters<typeof standingOf>[0]

describe('a machine that asks this browser to pair', () => {
  it('says one short line on its tile, whichever pairing sentence the door gave', () => {
    for (const message of [SEALED_ONLY_COPY.noCode, SEALED_ONLY_COPY.codeReplaced, SEALED_ONLY_COPY.unknown]) {
      expect(standingOf(row, { open: true, read: false, block: { kind: 'page', message } })).toEqual({ standing: 'blocked', say: SEALED_ONLY_TILE })
    }
    expect(SEALED_ONLY_TILE.length).toBeLessThanOrEqual(40)
  })

  it('any other page sentence stays whole on the tile (the frame clamps it)', () => {
    expect(standingOf(row, { open: true, read: false, block: { kind: 'page', message: 'That is not a machine.' } }).say).toBe('That is not a machine.')
  })
})

describe('MyGo draws the same screen', () => {
  it('caps the lines a machine’s screen may take, as the renderer clamps them', () => {
    const go = readFileSync(new URL('../native/app/stop_devices.go', import.meta.url), 'utf8')
    const body = go.slice(go.indexOf('func (s *Store) machineSay('), go.indexOf('\n}\n', go.indexOf('func (s *Store) machineSay(')))
    expect(body).toMatch(/\.MaxLines\(\d\)/)
  })
})

describe('the Devices page, with a machine that asks this browser to pair', () => {
  const tile = (name: string, say: string | null) => ({ name, say })
  it('says so over the machines, naming it and the way that exists, and never that signing in opens it', () => {
    const line = pairingBanner([tile('Road Laptop', null), tile('Studio Mac', SEALED_ONLY_TILE)])
    expect(line).toContain('Studio Mac')
    expect(line).toContain('New device → A phone')
    expect(line).toMatch(/pair/i)
    expect(line).not.toMatch(/sign(ing)? in/i)
  })

  it('says nothing when no machine asks for it', () => {
    expect(pairingBanner([tile('Road Laptop', null), tile('Attic Mac', 'Update Cookrew on Attic Mac.')])).toBeNull()
  })

  it('tells the person what to do, word for word in MyGo', () => {
    const line = pairingBanner([tile('Studio Mac', SEALED_ONLY_TILE)])
    expect(line).toBe('Pair this device with Studio Mac: on it, open New device → A phone, then type the code it shows on the pair page.')
    const go = readFileSync(new URL('../native/core/console/pass_seal_test.go', import.meta.url), 'utf8')
    expect(go).toContain(JSON.stringify(line))
    expect(readFileSync(new URL('../native/core/console/pass.go', import.meta.url), 'utf8')).toContain(JSON.stringify(SEALED_ONLY_TILE))
  })

  it('names more than one in one line', () => {
    expect(pairingBanner([tile('Studio Mac', SEALED_ONLY_TILE), tile('Road Laptop', SEALED_ONLY_TILE)])).toContain('Studio Mac and Road Laptop')
  })
})

