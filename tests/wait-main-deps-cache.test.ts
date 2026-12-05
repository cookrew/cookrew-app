// A TAG WAITS UNTIL MAIN'S CI HAS SAVED THE INSTALLED TREES. v0.7.4 was tagged
// with main: its Windows build looked at 16:01, the tree landed at 16:02, and
// the release installed from scratch (2026-12-03).
import { describe, expect, it } from 'vitest'
import { cacheSettled } from '../scripts/wait-main-deps-cache.mjs'

const SAVE = 'Save installed dependencies'
const job = (name: string, status: string, saveStatus?: string) => ({
  name,
  status,
  steps: saveStatus === undefined ? [] : [{ name: 'npm ci', status: 'completed' }, { name: SAVE, status: saveStatus }]
})

describe('cacheSettled', () => {
  it('is false while any check job has not reached its save', () => {
    expect(cacheSettled([job('check (ubuntu-latest, 1/3)', 'in_progress', 'completed'), job('check (macos-latest, 1/3)', 'queued')])).toBe(false)
    expect(cacheSettled([job('check (windows-2022, 1/3)', 'in_progress', 'in_progress')])).toBe(false)
  })

  it('is true once every check job saved, skipped its save, or ended', () => {
    expect(cacheSettled([
      job('check (ubuntu-latest, 1/3)', 'in_progress', 'completed'),
      job('check (macos-latest, 2/3)', 'in_progress', 'completed'),
      job('check (windows-2022, 1/3)', 'completed'),
      job('phone-core', 'queued')
    ])).toBe(true)
  })

  it('waits for deps-cache on a merge CI trusts, its skipped checks aside', () => {
    const skipped = { name: 'check (macos-latest, 1/3)', status: 'completed', conclusion: 'skipped', steps: [] }
    expect(cacheSettled([skipped, job('deps-cache (macOS)', 'in_progress')])).toBe(false)
    expect(cacheSettled([skipped, job('deps-cache (macOS)', 'in_progress', 'completed')])).toBe(true)
  })

  it('is false with no check job at all: the run has not been laid out yet', () => {
    expect(cacheSettled([job('phone-core', 'completed')])).toBe(false)
  })
})
