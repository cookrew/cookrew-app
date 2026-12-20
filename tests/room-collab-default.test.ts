import { describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRoomCollab, ROOM_COLLAB_ACK, type HostedVerdict } from '../src/main/room/room-collab'
import { collabNowOf } from '../src/shared/room-chat'

const fileIn = (): string => path.join(mkdtempSync(path.join(tmpdir(), 'room-collab-default-')), 'collab.json')
const collab = (file: string, defaultOn: boolean | undefined, hosted: HostedVerdict = 'verified') =>
  createRoomCollab({ file, hosted: async () => hosted, ...(defaultOn === undefined ? {} : { defaultOn }) })

// Owner 2026-12-20: sharing a cloud sandbox lets members prompt its agents unless the owner turns it off.
describe('a switch the owner never set', () => {
  it('is on for a Cookrew Cloud sandbox the registry confirms, and says it is the default', async () => {
    expect(await collab(fileIn(), true).state()).toMatchObject({ consent: true, on: true, byDefault: true, since: null, by: null })
  })

  it('is off anywhere else, as it always was', async () => {
    expect(await collab(fileIn(), undefined).state()).toMatchObject({ consent: false, on: false, byDefault: false })
    expect(await collab(fileIn(), false).state()).toMatchObject({ consent: false, on: false, byDefault: false })
  })

  it('still needs the registry’s yes', async () => {
    expect(await collab(fileIn(), true, 'not_hosted').state()).toMatchObject({ consent: true, on: false })
    expect(await collab(fileIn(), true, 'unknown').state()).toMatchObject({ consent: true, on: false })
  })

  it('stays off once the owner turns it off, in this run and the next', async () => {
    const file = fileIn()
    const first = collab(file, true)
    expect((await first.set(false, 'owner', undefined)).ok).toBe(true)
    expect(await first.state()).toMatchObject({ consent: false, on: false, byDefault: false })
    expect(await collab(file, true).state()).toMatchObject({ consent: false, on: false, byDefault: false })
  })

  it('is the owner’s own, not the default, once the owner turns it on', async () => {
    const file = fileIn()
    const one = collab(file, true)
    expect((await one.set(true, 'owner', ROOM_COLLAB_ACK)).ok).toBe(true)
    expect(await one.state()).toMatchObject({ consent: true, on: true, byDefault: false, by: 'owner' })
  })

  it('is off for a file that is there and cannot be read', async () => {
    const garbled = fileIn()
    writeFileSync(garbled, 'garbage')
    expect(await collab(garbled, true).state()).toMatchObject({ consent: false, on: false, byDefault: false })
    const dir = fileIn()
    writeFileSync(dir, '{}')
    chmodSync(dir, 0o000)
    // Root reads through the mode; anyone else must read it as off, never as "never set".
    if (process.getuid?.() !== 0) expect(await collab(dir, true).state()).toMatchObject({ consent: false, on: false })
  })
})

describe('the owner’s view of it', () => {
  it('says the default only while it is on', () => {
    expect(collabNowOf({ consent: true, hosted: 'verified', on: true, byDefault: true })).toEqual({ consent: true, hosted: 'verified', on: true, byDefault: true })
    expect(collabNowOf({ consent: true, hosted: 'unknown', on: true, byDefault: true })).toEqual({ consent: true, hosted: 'unknown', on: false, byDefault: false })
    expect(collabNowOf({ consent: true, hosted: 'verified', on: true })).toMatchObject({ on: true, byDefault: false })
  })
})
