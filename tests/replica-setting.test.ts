// THE PAGE REPLICA'S SWITCH (main/replica/replica-setting.ts): a file, off unless it says on.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseReplicaSetting, replicaEnabled, replicaSettingFile } from '../src/main/replica/replica-setting'

const dirs: string[] = []
const fileIn = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-setting-'))
  dirs.push(dir)
  return path.join(dir, 'replica.json')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('the replica switch', () => {
  it('lives in ~/.cookrew/replica.json', () => {
    expect(replicaSettingFile().endsWith(path.join('.cookrew', 'replica.json'))).toBe(true)
  })

  it('is on only for {"enabled": true}', () => {
    expect(parseReplicaSetting({ enabled: true })).toBe(true)
    expect(parseReplicaSetting({ enabled: false })).toBe(false)
    expect(parseReplicaSetting({ enabled: 'true' })).toBe(false)
    expect(parseReplicaSetting({ enabled: 1 })).toBe(false)
    expect(parseReplicaSetting([{ enabled: true }])).toBe(false)
    expect(parseReplicaSetting(null)).toBe(false)
  })

  it('is off when the file is absent, unreadable or not JSON', () => {
    const file = fileIn()
    expect(replicaEnabled(file)).toBe(false)
    writeFileSync(file, '{"enabled": tru')
    expect(replicaEnabled(file)).toBe(false)
  })

  it('is read again for every viewer, so turning it on or off needs no restart', () => {
    const file = fileIn()
    expect(replicaEnabled(file)).toBe(false)
    writeFileSync(file, '{"enabled": true}')
    expect(replicaEnabled(file)).toBe(true)
    writeFileSync(file, '{"enabled": false}')
    expect(replicaEnabled(file)).toBe(false)
    rmSync(file)
    expect(replicaEnabled(file)).toBe(false)
  })
})
