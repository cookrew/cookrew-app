import { describe, expect, it } from 'vitest'
import { sousDisabled } from '../src/main/sous-config'

/**
 * SOUS IN A SANDBOX (walked 2026-12-20): its default server is a local Ollama
 * the template does not carry. Every request was refused; the breaker tripped
 * three times in 40 minutes. A sandbox boot runs without it.
 */
describe('sousDisabled', () => {
  it('is on by default on a machine of the owner’s, and off when switched off', () => {
    expect(sousDisabled({})).toBe(false)
    expect(sousDisabled({ COOKREW_SOUS: '0' })).toBe(true)
  })

  it('is off in a sandbox boot: the server it would call is not there', () => {
    expect(sousDisabled({ COOKREW_SANDBOX_BOOT: '/home/user/.cookrew-boot' })).toBe(true)
  })

  it('stays on in a sandbox that is pointed at a server, or told it has one', () => {
    expect(sousDisabled({ COOKREW_SANDBOX_BOOT: '/b', COOKREW_SOUS_URL: 'http://10.0.0.2:11434' })).toBe(false)
    expect(sousDisabled({ COOKREW_SANDBOX_BOOT: '/b', COOKREW_SOUS: '1' })).toBe(false)
  })

  it('off wins over an address', () => {
    expect(sousDisabled({ COOKREW_SOUS: '0', COOKREW_SOUS_URL: 'http://10.0.0.2:11434' })).toBe(true)
  })
})
