import { describe, expect, it } from 'vitest'
import { detectLiveWork, liveStatusOn } from '../src/shared/turn'

// Shapes read off real panes, Claude Code 2.1.35x and Codex 0.179; the words are made up.
const RULE = '─'.repeat(60)
const claude = (above: string, footer = '  ⏵⏵ bypass permissions on (shift+tab to cycle)', draft = '❯\u00a0'): string => `${above}\n\n${RULE}\n${draft}\n${RULE}\n${footer}\n`
const codex = (above: string, footer: string): string => `${above}\n\n${RULE}\n› Ask Codex to do anything\n${RULE}\n  GPT-5.5 medium · ~/work · say ok\n${footer}\n`

describe('liveStatusOn: a turn running, by the rows a TUI says so in', () => {
  it.each([
    ["Claude's spinner row", claude('⏺ Reading\n\n✻ Stewing… (30m 56s · ↓ 21.4k tokens)')],
    ['a spinner row over its task list', claude('✶ Doing… (27m 47s · ↓ 29.6k tokens)\n  ⎿  ☐ one\n     ☐ two')],
    ["only Claude's footer", claude('⏺ word word word', '  ⏵⏵ bypass permissions on · esc to interrupt · ← 9 agents')],
    ["Codex's older row", codex('• Working (12s • esc to interrupt)', '  ? for shortcuts')],
    ["only Codex's footer, as it streams an answer", codex('• word word word', '  ← for agents · esc to interrupt                     ⚠ 1 warning · f2 to view')],
    ['a pane with no box in sight', '✻ Baking… (esc to interrupt)']
  ])('running: %s', (_name, screen) => expect(liveStatusOn(screen)).toBe(true))

  const quoted = '⏺ While it works the footer says "esc to interrupt", and the row reads\n  ✻ Baking… (3s · esc to interrupt)\n  • Working (12s • esc to interrupt)\n  so a turn is on.'
  it.each([
    ['a reply that quotes the words', claude(quoted)],
    ['the same under a finished line', claude(`${quoted}\n\n✻ Baked for 16s · done 9:13 AM`)],
    ['a draft that holds them', claude('⏺ Done.', '  ⏵⏵ bypass permissions on', '❯\u00a0press\n  esc to interrupt')],
    ['Codex, quoting', codex('• Press esc to interrupt it, then ask again.', '  ← for agents · ? for shortcuts')],
    ['a finished turn', claude('⏺ Done.\n\n✻ Brewed for 4m 15s')]
  ])('at rest: %s', (_name, screen) => expect(liveStatusOn(screen)).toBe(false))

  it('is why the chunk reader is not asked about a screen', () => expect(detectLiveWork(claude(quoted))).toBe(true))
})
