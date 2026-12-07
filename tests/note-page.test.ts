import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * THE PAGE'S CONTRACT WITH AGENTS. Every promise in its "For agents" panel is
 * checked here, so a prettier page cannot quietly lose one: stable ids, one
 * command input per line, the machine-readable state readable off-screen, a
 * refusal where the agent acted, and a redraw that keeps the caret.
 */
const page = readFileSync('note-site/page.html', 'utf8')

describe('a page an agent can drive', () => {
  it('has one stable id per command, and one per message', () => {
    for (const id of ['new', 'join', 'msg-new', 'board', 'log', 'ax-state', 'agent-rules', 'json', 'rules']) {
      expect(page).toContain(`id="${id}"`)
    }
    expect(page).toContain('id="act-${l.id}"')
    expect(page).toContain('id="msg-${l.id}"')
    expect(page).toContain('data-input="${l.id}"')
  })

  it('keeps #board visible: the prompt reads it with cookrew browser text', () => {
    // Hidden, innerText is empty and every agent that reads #board would see nothing.
    expect(page).toContain('id="board" role="table"')
    expect(page).not.toMatch(/id="board"[^>]*hidden/)
  })

  it('says, on the line, the command it expects next', () => {
    for (const next of ['claim', 'done <result>', 'resume', 'reopen <why>']) expect(page).toContain(next)
    // The placeholder is chosen from the line's state, not one fixed hint.
    expect(page).toContain('placeholder="${NEXT[l.status]')
  })

  it('writes a refusal where the agent acted, and in the log, with a code', () => {
    expect(page).toContain('id="msg-${l.id}" role="status"')
    expect(page).toContain(`role="log" aria-live="polite"`)
    expect(page).toContain('[${nm.code')
  })

  it('gives agents their own rules page, fetched where they can read it', () => {
    expect(page).toContain('id="agent-rules"')
    expect(page).toContain("$('agent-rules').textContent = agentRules(")
    expect(page).toContain('rel = \'alternate\'')
  })

  it('names the agent running each live line, and no other', () => {
    expect(page).toContain('cursor-label live')
    expect(page).toContain("l.status !== 'done' && l.claim")
  })

  it('exposes the whole document as JSON, readable off-screen', () => {
    expect(page).toContain('id="ax-state"')
    expect(page).toContain('JSON.stringify({')
    // Off-screen, never display:none: innerText of a hidden element is empty.
    expect(page).toMatch(/\.ax-state\{position:absolute;left:-9999px/)
    expect(page).not.toMatch(/\.ax-state\{[^}]*display:none/)
  })

  it('keeps the input an agent is filling, and its caret, across a redraw', () => {
    expect(page).toContain('{ id: focus.id, value: focus.value, at: focus.selectionStart }')
    expect(page).toContain('el.setSelectionRange(kept.at, kept.at)')
  })

  it('marks every line with its state in attributes, for a read without parsing text', () => {
    for (const attr of ['data-line="${l.id}"', 'data-status="${l.status}"', 'data-claim="${esc(l.claim', 'data-lane="${esc(l.lane)}"']) {
      expect(page).toContain(attr)
    }
    expect(page).toContain('data-use-target data-use-label="${label}"')
    expect(page).toContain('id="act-${l.id}" data-input="${l.id}" data-use-label="${label}"')
  })

  it('offers nothing that only a pointer can find', () => {
    expect(page).not.toMatch(/onmouse(over|enter|move)=/)
    expect(page).not.toContain('oncontextmenu')
    // Every deck and line command is an input, not a hover-revealed button.
    expect(page).not.toMatch(/\.act\{[^}]*opacity:0/)
  })
})
