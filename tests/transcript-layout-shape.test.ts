import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  path.join(__dirname, '..', 'src', 'renderer', 'src', 'TerminalOverlay.tsx'),
  'utf8',
)
describe('terminal transcript layout', () => {
  it('uses one nested transcript/live seam on desktop and phone', () => {
    const wrap = source.slice(source.indexOf('<div className="popout-terminal-wrap">'))
    expect(wrap).toContain('<TranscriptView')
    expect(wrap).toContain('<div ref={containerRef} className="popout-terminal" />')
    expect(wrap.indexOf('<div ref={containerRef} className="popout-terminal" />'))
      .toBeLessThan(wrap.indexOf('</TranscriptView>'))
    expect(source).not.toContain('LAB_CUT')
    expect(source).not.toContain('markStage')
  })


  // THE FOLD MAY NOT WIDEN THE CARD (owner, 2026-11-28: "thought 打开可以往右边滑动
  // 超出边界"). A step can hold a line nothing can break; opened, it used to stretch
  // the bubble and slide the card (measured: 336px row, 2862px of scroll). The
  // steps scroll inside the fold, so the sheet keeps its edge.
  it('a step that cannot wrap scrolls inside the fold, never the card', () => {
    const css = readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'src', 'transcript-paper.css'), 'utf8')
    const at = css.indexOf('.lod-overlay .look-chat .ctx-chat-tools {')
    expect(at).toBeGreaterThan(-1)
    const rule = css.slice(at, css.indexOf('}', at))
    expect(rule).toContain('min-width: 0')
    expect(rule).toContain('overflow-x: auto')
    const kids = css.slice(css.indexOf('.lod-overlay .look-chat .ctx-chat-tools >'))
    expect(kids.slice(0, kids.indexOf('}'))).toContain('overflow-x: auto')
  })
})
