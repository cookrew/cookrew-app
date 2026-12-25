// A LONG BRIEF IS RECORDED IN A PASTE WRAPPER. Claude Code writes a pasted prompt
// into its transcript as `\n\n<pasted_content id="7914">\n<the text>\n</pasted_content id="7914">\n`.
// The dispatch closer compares the delivered bytes with the turn's prompt exactly
// (promptAnswersDispatch), so a wrapped prompt never closed its dispatch: the
// sender waited ten minutes and read "interrupted: no outcome", and every other
// sender got `busy` meanwhile. 12-07: 186 of 516 asks in 48 h ended that way; 75
// of 83 checked were delivered and answered, matching once unwrapped.
// See postmortem/2026-12-07-asks-reported-lost-but-answered.md.
import { describe, expect, it } from 'vitest'
import { promptAnswersDispatch } from '../src/main/dispatch'
import { promptText, unwrapPastedContent } from '../src/shared/session-turns'

const brief = '[提测] two Linux fixes\n\n1) BRANCH / SHA\n   a) fix/linux-glibc @ 833151c5c'
const wrapped = (text: string, id = '7914'): string => `\n\n<pasted_content id="${id}">\n${text}\n</pasted_content id="${id}">\n`
const userRecord = (content: unknown) => ({ type: 'user', message: { content } })

describe('a pasted prompt is read as the text that was pasted', () => {
  it('unwraps the whole-prompt paste wrapper, hex or decimal id', () => {
    expect(unwrapPastedContent(wrapped(brief))).toBe(brief)
    expect(unwrapPastedContent(wrapped(brief, '6ece'))).toBe(brief)
    expect(unwrapPastedContent(`<pasted_content id="6ece">\n${brief}\n</pasted_content id="6ece">`)).toBe(brief)
  })

  it('leaves anything else as it is: plain text, a mismatched id, a wrapper inside typed words', () => {
    expect(unwrapPastedContent(brief)).toBe(brief)
    expect(unwrapPastedContent(`<pasted_content id="a">\n${brief}\n</pasted_content id="b">`)).toContain('<pasted_content id="a">')
    const mixed = `look at this:\n<pasted_content id="a">\n${brief}\n</pasted_content id="a">`
    expect(unwrapPastedContent(mixed)).toBe(mixed)
  })

  it('keeps a wrapper the sender itself sent (only the outer, Claude-made one comes off)', () => {
    const forwarded = `<pasted_content id="1">\nhello\n</pasted_content id="1">`
    expect(unwrapPastedContent(wrapped(forwarded, '2'))).toBe(forwarded)
  })

  it('a prompt recorded behind the pane boot line is the prompt the boot carried in', () => {
    // A prompt delivered while the pane was still booting shares one input line with the boot command
    // `clear; exec sh …/boot-cookrew_<card>.sh`: Claude then records both, the prompt pasted. The
    // dispatch stayed running for good (2026-12-25, a recruited trial agent).
    const booted = `clear; exec sh /var/folders/x/T/cookrew-runtime/boot-cookrew_e811e8fc.sh\n\n${wrapped(brief, '59af')}`
    expect(unwrapPastedContent(booted)).toBe(brief)
    const prompt = promptText(userRecord(booted))
    expect(prompt).toBe(brief)
    expect(promptAnswersDispatch(prompt ?? '', brief)).toBe(true)
    // A boot line in front of words that were not pasted: only the wrapper marks what Claude pasted.
    expect(unwrapPastedContent('clear; exec sh /x/boot-cookrew_e811.sh\n\nlook at this: hi')).toBe('clear; exec sh /x/boot-cookrew_e811.sh\n\nlook at this: hi')
  })

  it("a transcript's pasted user record closes the dispatch that sent it", () => {
    for (const content of [wrapped(brief), [{ type: 'text', text: wrapped(brief, '6ece') }]]) {
      const prompt = promptText(userRecord(content))
      expect(prompt).toBe(brief)
      expect(promptAnswersDispatch(prompt ?? '', brief)).toBe(true)
    }
  })
})
