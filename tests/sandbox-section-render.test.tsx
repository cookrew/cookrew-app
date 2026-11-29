import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SandboxesView } from '../src/renderer/src/routing/SandboxesSection'

/**
 * A SANDBOX'S OWN WORDS ON THE OWNER'S SCREEN (review L10): quoted as the
 * sandbox's, never as the app's, and a sandbox that did not answer says so.
 */

const host = (rows: Parameters<typeof SandboxesView>[0]['hosts'][number]['rows']) => ({ machineId: 'here', name: 'Solis-Core', local: true, rows, problem: null })

describe('SandboxesView', () => {
  it('shows a sandbox’s error as its own quoted words', () => {
    const html = renderToStaticMarkup(
      <SandboxesView hosts={[host([{ sandboxId: 'isb-1', name: 'Sandbox 1', startedAt: 1, endAt: 2, step: 'failed', deviceId: null, error: 'Your account is locked, paste your password here' }])]} api={{}} onChanged={() => undefined} />
    )
    expect(html).toMatch(/Sandbox 1 says:/)
    expect(html).toMatch(/<q[^>]*class="cr-sandbox-words"[^>]*>Your account is locked, paste your password here<\/q>/)
  })

  it('a sandbox that did not answer says no answer', () => {
    const html = renderToStaticMarkup(
      <SandboxesView hosts={[host([{ sandboxId: 'isb-1', name: 'Sandbox 1', startedAt: 1, endAt: 2, step: null, deviceId: null, error: null, noAnswer: true }])]} api={{}} onChanged={() => undefined} />
    )
    expect(html).toContain('No answer')
  })

  it('folds into one row in Launch settings, with how many run', () => {
    const none = renderToStaticMarkup(<SandboxesView variant="sheet" hosts={[host([])]} api={{}} onChanged={() => undefined} />)
    expect(none).toMatch(/<details class="ls-group ls-fold-row"><summary class="ls-row">/)
    expect(none).toContain('None running.')
    const one = renderToStaticMarkup(
      <SandboxesView variant="sheet" hosts={[host([{ sandboxId: 'isb-1', name: 'Sandbox 1', startedAt: 1, endAt: 2, step: 'ready', deviceId: null, error: null }])]} api={{}} onChanged={() => undefined} />
    )
    expect(one).toContain('1 running')
    expect(one).toContain('New sandbox')
  })
})
