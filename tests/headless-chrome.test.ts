import { describe, expect, it } from 'vitest'
import {
  STATIC_FRAME_HEARTBEAT_MS,
  chromeSpawnCommand,
  headlessLaunchArgs,
  internalPageKind,
  keychainOutOfReach,
  pollDelayMs,
  POLL_RELAXED_MS,
  shouldEmitFrame
} from '../src/main/headless-chrome'

// 2026-12-03: every card's Chrome under an isolated HOME (the e2e tests, a
// -sandbox QA copy) asked macOS to make a login keychain — "Keychain Not Found"
// (Cancel / Reset To Defaults) on the owner's desk — and its cookie store hung
// on the answer. Where the keychain is out of reach it uses Chrome's mock one.
describe('no keychain where there is none', () => {
  it('is out of reach only on a Mac whose HOME is not the account\'s own', () => {
    const account = (): string => '/Users/someone'
    expect(keychainOutOfReach({ HOME: '/tmp/crl-1/home' }, account, 'darwin')).toBe(true)
    expect(keychainOutOfReach({ HOME: '/Users/someone' }, account, 'darwin')).toBe(false)
    expect(keychainOutOfReach({ HOME: '/Users/someone/' }, account, 'darwin')).toBe(false)
    expect(keychainOutOfReach({ HOME: '/tmp/crl-1/home' }, () => '/home/someone', 'linux')).toBe(false)
    expect(keychainOutOfReach({}, account, 'darwin')).toBe(false)
    expect(keychainOutOfReach({ HOME: '/tmp/crl-1/home' }, () => { throw new Error('no passwd entry') }, 'darwin')).toBe(false)
  })

  it('then gives Chrome the mock keychain, and only then; the page stays last', () => {
    const mocked = headlessLaunchArgs('/profiles/b1', 720, 560, 'https://example.test', { mockKeychain: true })
    expect(mocked).toContain('--use-mock-keychain')
    expect(mocked.at(-1)).toBe('https://example.test')
    expect(headlessLaunchArgs('/profiles/b1', 720, 560, 'https://example.test')).not.toContain('--use-mock-keychain')
  })
})

// macOS 2026-11-16: Chrome hard-links its own executable into a code-sign
// clone at launch. Spawned by Cookrew, Cookrew is the responsible app, so App
// Management blocks it and names Cookrew ("was prevented from modifying apps").
describe('who Chrome answers to', () => {
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

  it('goes through the launcher, Chrome first, so Chrome is its own responsible app', () => {
    expect(chromeSpawnCommand(chrome, ['--headless=new', 'about:blank'], '/res/cr-disclaim')).toEqual({
      command: '/res/cr-disclaim',
      args: [chrome, '--headless=new', 'about:blank']
    })
  })

  it('spawns Chrome directly when there is no launcher', () => {
    expect(chromeSpawnCommand(chrome, ['about:blank'], undefined)).toEqual({ command: chrome, args: ['about:blank'] })
  })
})

describe('headless profile storage flags', () => {
  it('disables background components and on-device model downloads per profile', () => {
    const args = headlessLaunchArgs('/profiles/browser-1', 720, 560, 'https://example.test')
    expect(args).toContain('--disable-background-networking')
    expect(args).toContain('--disable-component-update')
    expect(args).toContain('--disable-sync')
    const features = args.find((arg) => arg.startsWith('--disable-features=')) ?? ''
    expect(features).toContain('OptimizationGuideModelDownloading')
    expect(features).toContain('OnDeviceModel')
  })
})

describe('headless sign-in flag (owner ruling 2026-11-08)', () => {
  it('turns off the AutomationControlled blink feature so a remote-debugged card is not marked navigator.webdriver', () => {
    const args = headlessLaunchArgs('/profiles/browser-1', 720, 560, 'https://example.test')
    expect(args).toContain('--disable-blink-features=AutomationControlled')
  })

  it('keeps Google sign-in on the web only, so Chrome never adopts the account', () => {
    const args = headlessLaunchArgs('/profiles/browser-1', 720, 560, 'https://example.test')
    expect(args).toContain('--allow-browser-signin=false')
  })

  it('keeps the page address last, after every flag', () => {
    const args = headlessLaunchArgs('/profiles/browser-1', 720, 560, 'https://example.test')
    expect(args.at(-1)).toBe('https://example.test')
  })

  it('ends the options before the address, so an address that begins with a dash is never a switch', () => {
    for (const address of ['-user-agent=x', '--remote-debugging-address=0.0.0.0', '/switch', 'https://example.test']) {
      const args = headlessLaunchArgs('/profiles/browser-1', 720, 560, address, { mockKeychain: true })
      expect(args.at(-1)).toBe(address)
      expect(args.at(-2)).toBe('--')
      // The only place the two dashes stand: every option is before them.
      expect(args.indexOf('--')).toBe(args.length - 2)
    }
  })
})

describe('pages Chrome opens on its own', () => {
  it('tells chrome:// pages, Chrome UI bubbles and sites apart', () => {
    expect(internalPageKind('chrome://settings/help')).toBe('page')
    expect(internalPageKind('chrome-untrusted://print/')).toBe('page')
    expect(internalPageKind('chrome://signin-dice-web-intercept.top-chrome/chrome-signin')).toBe('browser-ui')
    expect(internalPageKind('https://accounts.google.com/')).toBe('site')
    expect(internalPageKind('about:blank')).toBe('site')
    expect(internalPageKind('')).toBe('site')
    expect(internalPageKind('https://chrome.example/settings')).toBe('site')
  })
})

describe('headless static-frame liveness', () => {
  it('deduplicates rapid repeats but emits a heartbeat before the UI stale window', () => {
    expect(shouldEmitFrame('same', 'same', 100, 0)).toBe(true)
    expect(shouldEmitFrame('same', 'same', STATIC_FRAME_HEARTBEAT_MS, 1)).toBe(false)
    expect(shouldEmitFrame('same', 'same', STATIC_FRAME_HEARTBEAT_MS + 1, 1)).toBe(true)
  })

  it('always emits changed frames', () => {
    expect(shouldEmitFrame('next', 'previous', 2, 1)).toBe(true)
  })

  it('compares the frames themselves: a JPEG equal to the last one is a repeat, any byte different is news', () => {
    const frame = 'A'.repeat(200_000)
    expect(shouldEmitFrame(`${frame}`, frame, 100, 1)).toBe(false)
    expect(shouldEmitFrame(`${frame.slice(0, -1)}B`, frame, 100, 1)).toBe(true)
  })
})

describe('poll pacing (perf 2026-12-20)', () => {
  it('is fast only while the poll is the picture source; relaxed under a live screencast or with nobody watching', () => {
    expect(pollDelayMs({ watched: true, screencastCovers: false })).toBe(66)
    expect(pollDelayMs({ watched: true, screencastCovers: true })).toBe(POLL_RELAXED_MS)
    expect(pollDelayMs({ watched: false, screencastCovers: false })).toBe(POLL_RELAXED_MS)
    // Still well inside the heartbeat, so a still page keeps saying itself in time.
    expect(POLL_RELAXED_MS).toBeLessThan(STATIC_FRAME_HEARTBEAT_MS)
  })
})
