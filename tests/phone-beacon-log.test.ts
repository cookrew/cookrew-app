// A PHONE'S VITALS (main/phone-beacon-log.ts): in the state folder, this account's alone and small;
// what an older version left in the shared temp folder goes at a start.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import type http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleMobileApi } from '../src/main/mobile-api'
import { appendPhoneBeacon, BEACON_MAX_BYTES, phoneBeaconFile, removeOldPhoneBeacon } from '../src/main/phone-beacon-log'

const mode = (at: string): number => statSync(at).mode & 0o777
let box: string
const before = process.env.COOKREW_HOME

beforeEach(() => {
  box = mkdtempSync(path.join(tmpdir(), 'phone-beacon-'))
  process.env.COOKREW_HOME = path.join(box, 'state')
})
afterEach(() => {
  if (before === undefined) delete process.env.COOKREW_HOME
  else process.env.COOKREW_HOME = before
  rmSync(box, { recursive: true, force: true })
})

describe('the beacon', () => {
  it('lands in the state folder\'s logs through its route, and nowhere in the temp folder', async () => {
    const request = Object.assign(Readable.from([Buffer.from('{"t":7,"heap":12}')]), { method: 'POST', url: '/api/beacon', headers: { 'content-type': 'application/json' } }) as unknown as http.IncomingMessage
    const status: number[] = []
    const response = { writeHead: (code: number) => (status.push(code), response), setHeader: () => response, end: () => response } as unknown as http.ServerResponse
    await handleMobileApi(request, response, new URL('http://localhost/api/beacon'), {} as never)
    for (let i = 0; i < 50 && !existsSync(phoneBeaconFile()); i += 1) await new Promise((r) => setTimeout(r, 5))
    expect(status).toEqual([204])
    expect(phoneBeaconFile()).toBe(path.join(box, 'state', 'logs', 'phone-beacon.log'))
    expect(readFileSync(phoneBeaconFile(), 'utf8')).toMatch(/^\d{4}-\S+ \{"t":7,"heap":12\}\n$/)
  })

  it.skipIf(process.platform === 'win32')('is private whatever the umask', async () => {
    const umask = process.umask(0)
    try {
      await appendPhoneBeacon('one\n')
    } finally {
      process.umask(umask)
    }
    expect([mode(phoneBeaconFile()), mode(path.dirname(phoneBeaconFile()))]).toEqual([0o600, 0o700])
  })

  it('stays small when two phones write at once, each line whole and in turn', async () => {
    const full = 'x'.repeat(BEACON_MAX_BYTES + 1)
    await Promise.all([full, 'a\n', 'b\n', 'c\n'].map((line) => appendPhoneBeacon(line)))
    expect(readFileSync(phoneBeaconFile(), 'utf8')).toBe('a\nb\nc\n')
    expect(statSync(`${phoneBeaconFile()}.1`).size).toBe(BEACON_MAX_BYTES + 1)
  })

  it('one that cannot be written is said once a run, without its path, and the next that can is written', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    writeFileSync(path.join(box, 'file'), '')
    const nowhere = path.join(box, 'file', 'logs', 'a.log')
    await appendPhoneBeacon('x', nowhere)
    await appendPhoneBeacon('x', nowhere)
    expect(said).toHaveBeenCalledTimes(1)
    expect(String(said.mock.calls[0][0])).toMatch(/\(ENOTDIR\)$/)
    expect(String(said.mock.calls[0][0])).not.toContain(box)
    said.mockRestore()
    await appendPhoneBeacon('after\n')
    expect(readFileSync(phoneBeaconFile(), 'utf8')).toBe('after\n')
  })
})

describe('the old one in the temp folder', () => {
  it('goes; a link planted at its name goes, and what it names stays', () => {
    const old = path.join(box, 'cookrew-phone-beacon.log')
    removeOldPhoneBeacon(box) // nothing there
    writeFileSync(old, 'vitals')
    removeOldPhoneBeacon(box)
    expect(existsSync(old)).toBe(false)
    if (process.platform === 'win32') return
    const theirs = path.join(box, 'theirs')
    writeFileSync(theirs, 'theirs')
    symlinkSync(theirs, old)
    removeOldPhoneBeacon(box)
    expect([existsSync(old), readFileSync(theirs, 'utf8')]).toEqual([false, 'theirs'])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('that may not be taken away stops nothing', () => {
    writeFileSync(path.join(box, 'cookrew-phone-beacon.log'), 'vitals')
    chmodSync(box, 0o500)
    try {
      expect(() => removeOldPhoneBeacon(box)).not.toThrow()
    } finally {
      chmodSync(box, 0o700)
    }
  })
})
