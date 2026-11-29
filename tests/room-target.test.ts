import { mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readRoomTarget, roomTargetNow, writeRoomTarget } from '../src/main/room/room-target'

const file = (): string => path.join(mkdtempSync(path.join(tmpdir(), 'room-target-')), 'room', 'target.json')
const boot = { cardId: 'boot-card', dir: '/home/user/work/main' }

describe('room target', () => {
  it('a share’s card and folder become the room’s, written private and read back', () => {
    const f = file()
    writeRoomTarget(f, { cardId: 'share-card', dir: '/home/user/work/app-abc123' })
    expect(readRoomTarget(f)).toEqual({ cardId: 'share-card', dir: '/home/user/work/app-abc123' })
    // POSIX modes: Windows has none to read (its files say 0o666).
    if (process.platform !== 'win32') expect(statSync(f).mode & 0o777).toBe(0o600)
    expect(roomTargetNow({ target: readRoomTarget(f), cardExists: () => true, boot })).toEqual({ cardId: 'share-card', dir: '/home/user/work/app-abc123' })
  })

  it('keeps the boot’s card and folder before any share, or once the share’s card is gone', () => {
    expect(roomTargetNow({ target: null, cardExists: () => true, boot })).toEqual(boot)
    expect(roomTargetNow({ target: { cardId: 'gone', dir: '/x' }, cardExists: () => false, boot })).toEqual(boot)
  })

  it('reads a damaged or strange file as no target', () => {
    const f = file()
    writeRoomTarget(f, { cardId: 'ok', dir: '/a' })
    for (const bad of ['{', '{"cardId":"../x","dir":"/a"}', '{"cardId":"ok","dir":"relative"}', '[]']) {
      writeFileSync(f, bad)
      expect(readRoomTarget(f), bad).toBeNull()
    }
    expect(() => writeRoomTarget(f, { cardId: 'a b', dir: '/a' })).toThrow()
  })
})
