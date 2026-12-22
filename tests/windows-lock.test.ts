import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dropWindowsLock, imageInTasklist, takeWindowsLock, type WindowsLockPorts } from '../src/main/daemon/windows-lock'

let dir: string
const lockFile = (): string => path.join(dir, 'SingletonLock')
const ports = (over: Partial<WindowsLockPorts> = {}): WindowsLockPorts => ({ pid: 42, alive: () => false, imageOf: () => null, image: 'cookrewd.exe', ...over })

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'cookrew-winlock-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('the single-instance lock on Windows', () => {
  it('is a plain file, which needs no right to make links, and goes with its process', () => {
    expect(takeWindowsLock(dir, ports())).toBe(true)
    expect(readFileSync(lockFile(), 'utf8')).toBe('42')
    dropWindowsLock(dir, 7)
    expect(existsSync(lockFile())).toBe(true)
    dropWindowsLock(dir, 42)
    expect(existsSync(lockFile())).toBe(false)
  })

  it('makes the folder on a first start', () => {
    expect(takeWindowsLock(path.join(dir, 'Cookrew'), ports())).toBe(true)
  })

  it('refuses while another cookrewd holds it, or while Windows does not say what does', () => {
    writeFileSync(lockFile(), '7')
    expect(takeWindowsLock(dir, ports({ alive: () => true, imageOf: () => 'Cookrewd.exe' }))).toBe(false)
    expect(takeWindowsLock(dir, ports({ alive: () => true, imageOf: () => null }))).toBe(false)
    expect(readFileSync(lockFile(), 'utf8')).toBe('7')
  })

  it('takes over a dead lock, and one whose pid Windows gave to another program', () => {
    writeFileSync(lockFile(), '7')
    expect(takeWindowsLock(dir, ports())).toBe(true)
    writeFileSync(lockFile(), '7')
    expect(takeWindowsLock(dir, ports({ alive: () => true, imageOf: () => 'svchost.exe' }))).toBe(true)
    expect(readFileSync(lockFile(), 'utf8')).toBe('42')
  })

  it('takes over a half-written lock, and the link an elevated 0.8.x left', () => {
    writeFileSync(lockFile(), '')
    expect(takeWindowsLock(dir, ports({ alive: () => true }))).toBe(true)
    rmSync(lockFile())
    symlinkSync('MY-PC-7', lockFile())
    expect(takeWindowsLock(dir, ports({ alive: () => true, imageOf: () => 'cookrewd.exe' }))).toBe(false)
    expect(takeWindowsLock(dir, ports())).toBe(true)
    expect(readFileSync(lockFile(), 'utf8')).toBe('42')
  })
})

it('reads the program out of tasklist, in any language of its "none found" line', () => {
  expect(imageInTasklist('"cookrewd.exe","7","Console","1","90,000 K"\r\n', 7)).toBe('cookrewd.exe')
  expect(imageInTasklist('"cookrewd.exe","77","Console","1","90,000 K"\r\n', 7)).toBe(null)
  expect(imageInTasklist('信息: 没有运行的任务匹配指定标准。\r\n', 7)).toBe(null)
})
