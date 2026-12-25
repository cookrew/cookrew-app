import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { claudeBoxEmpty } from '../src/main/harness-input'

// Read off real panes on 2026-12-25 (Claude Code 2.1.337), cut to a narrow width.
const rule = '─'.repeat(60)
const foot = '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← 9 agents'
const screen = (...box: string[]): string => ['⏺ Done.', '', rule, ...box, rule, foot].join('\n')

describe('an old "draft in its box" mark does not keep an idle agent awake (owner 12-25: 8 of 9 such boxes were empty)', () => {
  it('reads the bare prompt mark as an empty box', () => {
    expect(claudeBoxEmpty(screen('❯'))).toBe(true)
    expect(claudeBoxEmpty(screen('❯\u00a0'))).toBe(true)
  })

  it('never takes a box with anything in it for empty', () => {
    expect(claudeBoxEmpty(screen('❯\u00a0/goal make one more game'))).toBe(false)
    expect(claudeBoxEmpty(screen('❯\u00a0', '  a second row'))).toBe(false)
    expect(claudeBoxEmpty(screen('! ls'))).toBe(false)
  })

  it('never takes a screen without the box for empty', () => {
    expect(claudeBoxEmpty('')).toBe(false)
    expect(claudeBoxEmpty('drej@mac ~ %')).toBe(false)
    expect(claudeBoxEmpty(['Do you want to proceed?', '❯ 1. Yes', '  2. No'].join('\n'))).toBe(false)
  })

  it('is asked at the last moment before an agent is ended', () => {
    const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
    const ending = main.slice(main.indexOf('async function confirmSleep'), main.indexOf('const sleepSweepTimer'))
    expect(ending.indexOf('boxReadsEmpty(id)')).toBeGreaterThan(0)
    expect(ending.indexOf('boxReadsEmpty(id)')).toBeLessThan(ending.indexOf('putAgentToSleep('))
  })
})
