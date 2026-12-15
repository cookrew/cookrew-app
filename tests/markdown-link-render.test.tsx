// A reply that says [run 49457122599](https://…) shows its words as a link
// (owner, 12-15), not as brackets and a URL.
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MarkdownText } from '../src/renderer/src/MarkdownText'

const href = 'https://github.com/cookrew/cookrew-app/actions/runs/49457122599'
const html = (source: string): string => renderToStaticMarkup(<MarkdownText source={source} />)

describe('a markdown link in a reply', () => {
  it('is an anchor to its page, in a new tab, and never the raw syntax', () => {
    const out = html(`[run 49457122599](${href}) is green`)
    expect(out).toContain(`<a href="${href}" target="_blank" rel="noopener noreferrer">run 49457122599</a>`)
    expect(out).toContain(' is green')
    expect(out).not.toContain(`](${href})`)
  })

  it('keeps its label parsed: bold inside a link is bold', () => {
    expect(html('[**docs**](https://cookrew.dev/docs)')).toContain(
      '<a href="https://cookrew.dev/docs" target="_blank" rel="noopener noreferrer"><strong>docs</strong></a>'
    )
  })

  it('a link that is not a web page stays the words it was', () => {
    expect(html('[x](javascript:alert(1))')).not.toContain('<a ')
    expect(html('[x](/relative/path)')).not.toContain('<a ')
  })

  it('wears the reply link style of the paper', () => {
    const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.ctx-block-reply a \{[^}]*color:\s*var\(--amber\);[^}]*text-decoration:\s*underline;/)
  })
})
