import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RELAY_DIR, buildBundle, runBundle } from './support/bundle'

/**
 * WHAT THE PROGRAM OWES THE CODE IT SHIPS WITH, printed by `--licenses` and
 * written beside the bundle as LICENSES.txt: the relay's own MIT licence and
 * coturn's BSD-3-Clause, which the TURN half (P2) runs alongside it. The BSD
 * text is upstream's LICENSE, byte for byte, pinned by its digest here so an
 * edit to it cannot pass unnoticed.
 */

const COTURN_FILE = path.join(RELAY_DIR, 'licenses/coturn-LICENSE.txt')
/** sha256 of https://raw.githubusercontent.com/coturn/coturn/master/LICENSE as fetched 2026-11-26. */
const COTURN_SHA256 = '9add1798fa67dba2172d7b160dae18e190470a0ff7f4938fe5aad4122c19dc1f'

let dir: string
let bundle: string

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'relay-licenses-'))
  bundle = buildBundle(dir)
}, 60_000)

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('--licenses', () => {
  it('keeps coturn’s licence exactly as upstream wrote it', () => {
    expect(createHash('sha256').update(readFileSync(COTURN_FILE)).digest('hex')).toBe(COTURN_SHA256)
  })

  it('prints coturn’s BSD-3-Clause text whole, from the bundle alone', () => {
    const ran = runBundle(bundle, ['--licenses'])
    expect(ran.status).toBe(0)
    expect(ran.stdout).toContain('coturn')
    expect(ran.stdout).toContain('BSD-3-Clause')
    expect(ran.stdout).toContain(readFileSync(COTURN_FILE, 'utf8').trim())
    expect(ran.stdout).toContain('Copyright (C) 2011, 2012, 2013 Citrix Systems')
    expect(ran.stdout).toContain('3. Neither the name of the project nor the names of its contributors')
  })

  it('prints the relay’s own MIT licence', () => {
    const ran = runBundle(bundle, ['--licenses'])
    expect(ran.stdout).toContain('cookrew-relay')
    expect(ran.stdout).toContain(readFileSync(path.join(RELAY_DIR, '../LICENSE'), 'utf8').trim())
  })

  it('is the same text the build wrote beside the bundle as LICENSES.txt', () => {
    const ran = runBundle(bundle, ['--licenses'])
    expect(ran.stdout.trimEnd()).toBe(readFileSync(path.join(dir, 'LICENSES.txt'), 'utf8').trimEnd())
  })
})
