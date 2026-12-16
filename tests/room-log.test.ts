import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createRoomLog, ROOM_FILE_ROTATE_BYTES, ROOM_KEPT_MAX } from '../src/main/room/room-log'

const owner = { username: 'drej', role: 'owner' as const }
const fresh = (): string => path.join(mkdtempSync(path.join(tmpdir(), 'room-log-')), 'room', 'chat.jsonl')

describe('room log', () => {
  it('keeps at most ROOM_KEPT_MAX messages in memory, the newest, with ids still rising', () => {
    const log = createRoomLog()
    for (let i = 0; i < ROOM_KEPT_MAX + 25; i += 1) log.append(owner, `m${i}`)
    const all = log.latest(ROOM_KEPT_MAX * 2)
    expect(all).toHaveLength(ROOM_KEPT_MAX)
    expect(all[0].text).toBe('m25')
    expect(all.at(-1)?.id).toBe(ROOM_KEPT_MAX + 25)
    expect(log.after(0, 1)[0].text).toBe('m25')
  })

  it('reads back only the tail of a big file and goes on from its last id', () => {
    const file = fresh()
    createRoomLog({ file }).append(owner, 'first')
    const filler = Array.from({ length: 30000 }, (_, i) => JSON.stringify({ id: i + 2, at: 1, author: owner, text: 'x'.repeat(150) })).join('\n')
    writeFileSync(file, `${readFileSync(file, 'utf8')}${filler}\n`)
    const log = createRoomLog({ file })
    const kept = log.latest(ROOM_KEPT_MAX * 2)
    expect(kept.length).toBeLessThanOrEqual(ROOM_KEPT_MAX)
    expect(kept.some((one) => one.text === 'first')).toBe(false)
    expect(log.append(owner, 'next').id).toBe(30002)
  })

  it('rotates the file past ROOM_FILE_ROTATE_BYTES and keeps one older copy', () => {
    const file = fresh()
    const log = createRoomLog({ file })
    const big = 'y'.repeat(3900)
    const needed = Math.ceil(ROOM_FILE_ROTATE_BYTES / 4000) + 600
    for (let i = 0; i < needed; i += 1) log.append(owner, big)
    expect(existsSync(`${file}.1`)).toBe(true)
    expect(statSync(file).size).toBeLessThan(ROOM_FILE_ROTATE_BYTES)
    expect(createRoomLog({ file }).append(owner, 'after').id).toBe(needed + 1)
  })
})
