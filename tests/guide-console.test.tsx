import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/api', () => ({ cookrew: () => ({}) }))
const { GuideCardView } = await import('../src/renderer/src/zoom/GuideCards')

const guide = { id: 'g1', title: 'Sign in on the phone', steps: ['Tap Sign in', 'Type the password'], at: 0, agentId: 'a1', agentName: 'Atlas', workspaceId: 'w', startedAt: 1 }

/** A guide's card in the HITL box: the step in the agent's words, the agent's cursor on it, Next and Done. */
describe('the guide card', () => {
  it('shows the current step, the cursor, and where it is in the walk', () => {
    const html = renderToStaticMarkup(createElement(GuideCardView, { guide, busy: false, failed: false, act: () => {}, agent: () => 'var(--seal, #a8692b)' }))
    expect(html).toContain('Sign in on the phone')
    expect(html).toContain('step 1 of 2')
    expect(html).toContain('Tap Sign in')
    expect(html).toContain('zv-guide-cursor')
    expect(html).toContain('>Next</button>')
    expect(html).toContain('Atlas walks you through it')
    const last = renderToStaticMarkup(createElement(GuideCardView, { guide: { ...guide, at: 1 }, busy: false, failed: true, act: () => {}, agent: () => 'red' }))
    expect(last).toContain('>Finish</button>')
    expect(last).toContain('not sent, try again')
  })

  it('is in the HITL box, and the CLI raises one', () => {
    expect(readFileSync('src/renderer/src/zoom/BarGroups.tsx', 'utf8')).toContain('<GuideCards agents={agents} />')
    const socket = readFileSync('src/main/socket-server.ts', 'utf8')
    expect(socket).toContain("case 'guide':")
    expect(socket).toContain('cookrew guide "<title>"')
  })
})
