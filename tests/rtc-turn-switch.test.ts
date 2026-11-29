// THE TURN PATH IS OFF UNTIL TURNED ON, ON BOTH SIDES, AND ASKED FOR ONLY OFF
// THE LAN: the Mac's ~/.cookrew/rtc-turn.json (main/rtc-turn-setting.ts), the
// console's localStorage flag (path/rtc-turn-flag.ts), and the offer's own
// `turn` field (shared/rtc-offer-body.ts) that says this knock is off-LAN.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readRtcTurnSetting } from '../src/main/rtc-turn-setting'
import { RTC_TURN_FLAG, rtcTurnEnabled } from '../src/renderer/src/path/rtc-turn-flag'
import { readRtcOfferBody, rtcOfferBody } from '../src/shared/rtc-offer-body'
import { createConsoleTurn } from '../src/renderer/src/path/rtc-turn'

const dirs: string[] = []
const fileWith = (text: string | null): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rtc-turn-setting-'))
  dirs.push(dir)
  const file = path.join(dir, 'rtc-turn.json')
  if (text !== null) writeFileSync(file, text)
  return file
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('the Mac setting (~/.cookrew/rtc-turn.json)', () => {
  it('is off with no file, and on only for {"enabled": true}', () => {
    expect(readRtcTurnSetting(fileWith(null))).toBe(false)
    expect(readRtcTurnSetting(fileWith('{"enabled": true}'))).toBe(true)
  })

  it('is off for anything else: false, a string, junk, an array', () => {
    for (const text of ['{"enabled": false}', '{"enabled": "yes"}', 'not json', '[true]', '']) {
      expect(readRtcTurnSetting(fileWith(text)), text).toBe(false)
    }
  })
})

describe('the console flag (localStorage cookrew.rtcTurn)', () => {
  const storage = (value: string | null): Pick<Storage, 'getItem'> => ({ getItem: (key) => (key === RTC_TURN_FLAG ? value : null) })

  it('is off unless set to "1"', () => {
    expect(rtcTurnEnabled(null)).toBe(false)
    expect(rtcTurnEnabled(storage(null))).toBe(false)
    expect(rtcTurnEnabled(storage('0'))).toBe(false)
    expect(rtcTurnEnabled(storage('1'))).toBe(true)
  })

  it('is off when storage throws (a private window)', () => {
    expect(rtcTurnEnabled({ getItem: () => { throw new Error('denied') } })).toBe(false)
  })

  it('off by default: a console with a node for the machine asks nothing of it', async () => {
    const http = vi.fn()
    const get = vi.fn(async () => 'claims.sig')
    const turn = createConsoleTurn({
      nodeFor: () => ({ node: { id: 'hkg-1', origin: 'https://relay-hkg.cookrew.dev' }, passes: { get, drop: () => undefined, clear: () => undefined } }),
      http
    })
    expect(turn.known('a'.repeat(64))).toBe(false)
    expect(await turn.iceServers('a'.repeat(64))).toBeNull()
    expect(get).not.toHaveBeenCalled()
    expect(http).not.toHaveBeenCalled()
  })
})

describe('the offer body', () => {
  it('says turn only for an off-LAN knock, and is today\'s body otherwise', () => {
    expect(rtcOfferBody('v=0', true)).toEqual({ sdp: 'v=0', turn: true })
    expect(rtcOfferBody('v=0', false)).toEqual({ sdp: 'v=0' })
  })

  it('is read strictly: only `true` asks for TURN, and the sdp is bounded as before', () => {
    expect(readRtcOfferBody({ sdp: 'v=0', turn: true })).toEqual({ sdp: 'v=0', turn: true })
    expect(readRtcOfferBody({ sdp: 'v=0' })).toEqual({ sdp: 'v=0', turn: false })
    expect(readRtcOfferBody({ sdp: 'v=0', turn: 'yes' })).toEqual({ sdp: 'v=0', turn: false })
    expect(readRtcOfferBody({ sdp: '' })).toBeNull()
    expect(readRtcOfferBody({ sdp: 'v'.repeat(64_001) })).toBeNull()
    expect(readRtcOfferBody(null)).toBeNull()
  })
})
