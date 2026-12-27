import { describe, expect, it } from 'vitest'
import { canonicalExternalUrl, canonicalWebUrl } from '../src/shared/external-url'

describe('canonicalWebUrl — what actually gets opened', () => {
  it('returns the parsed href, never the raw string', () => {
    // WHATWG URL strips embedded tab/LF and trims whitespace, so a raw string
    // that VALIDATES as https can read differently to the OS parser it is
    // handed to. Opening the canonical form is the fix; this pins it.
    expect(canonicalWebUrl('ht\ntps://example.com')).toBe('https://example.com/')
    expect(canonicalWebUrl('h\ttt\np://example.com')).toBe('http://example.com/')
    expect(canonicalWebUrl(' https://example.com')).toBe('https://example.com/')
  })

  it('percent-encodes shell-hostile characters into the canonical form', () => {
    expect(canonicalWebUrl('https://example.com/" & calc.exe')).toBe(
      'https://example.com/%22%20&%20calc.exe'
    )
  })

  it('is null exactly where isWebUrl refuses', () => {
    expect(canonicalWebUrl('file:///etc/hosts')).toBeNull()
    expect(canonicalWebUrl('about:blank')).toBeNull()
    expect(canonicalWebUrl('chrome-error://chromewebdata/')).toBeNull()
    expect(canonicalWebUrl('')).toBeNull()
  })
})

/**
 * Local docs are a first-class thing to hand off: reports are produced as
 * .html on disk and opened in a canvas browser, and "read this properly / on
 * my phone" means a real browser. Refusing every file: URL made that button
 * permanently dead on exactly the cards it was needed for.
 *
 * But file: is NOT web: shell.openExternal hands the path to the OS default
 * handler for that FILE TYPE, so `.command`, `.app` or `.sh` would RUN rather
 * than render. A page can steer a tab's url (did-navigate, window.open), so
 * the boundary cannot assume the string came from the user.
 */
describe('canonicalExternalUrl — local files, without handing the OS an executable', () => {
  it('opens the local documents this app produces', () => {
    for (const url of [
      'file:///Users/drej/workspace/cookrew-dev/docs/design/herdr-migration-plan.html',
      'file:///tmp/report.htm',
      'file:///tmp/spec.pdf',
      'file:///tmp/notes.md',
      'file:///tmp/data.csv',
      'file:///tmp/shot.png'
    ]) {
      expect(canonicalExternalUrl(url)).not.toBeNull()
    }
  })

  it('REFUSES anything the OS would execute rather than render', () => {
    for (const url of [
      'file:///tmp/evil.command',
      'file:///tmp/evil.sh',
      'file:///Applications/Calculator.app',
      'file:///tmp/installer.pkg',
      'file:///tmp/thing.dmg',
      'file:///tmp/macro.scpt',
      'file:///tmp/x.terminal'
    ]) {
      expect(canonicalExternalUrl(url)).toBeNull()
    }
  })

  it('refuses a file with no extension at all — unknown handler, unknown result', () => {
    expect(canonicalExternalUrl('file:///tmp/mystery')).toBeNull()
    expect(canonicalExternalUrl('file:///tmp/')).toBeNull()
  })

  it('is not fooled by an extension in the query or fragment', () => {
    expect(canonicalExternalUrl('file:///tmp/evil.command?x=.html')).toBeNull()
    expect(canonicalExternalUrl('file:///tmp/evil.command#.html')).toBeNull()
  })

  it('never hands over a file on another computer, however its address is written', () => {
    for (const url of [
      'file:////server/share/x.html',
      'file://///server/share/x.html',
      'file://server/share/x.html',
      'file:///\\\\server\\share\\x.html',
      'file:\\\\server\\share\\x.html',
      'file:///%2F%2Fserver/share/x.html',
      'file:///%5C%5Cserver%5Cshare%5Cx.html',
      'file:///%2f%5cserver/share/x.html'
    ]) {
      expect(canonicalExternalUrl(url), url).toBeNull()
    }
    // A file of this computer, named with its own host or a drive, still opens.
    expect(canonicalExternalUrl('file://localhost/tmp/report.html')).toBe('file:///tmp/report.html')
    expect(canonicalExternalUrl('file:///C:/reports/q3.html')).toBe('file:///C:/reports/q3.html')
    expect(canonicalExternalUrl('file:///tmp/a%20b/report.html')).toBe('file:///tmp/a%20b/report.html')
  })

  it('matches the extension case-insensitively', () => {
    expect(canonicalExternalUrl('file:///tmp/Report.HTML')).not.toBeNull()
  })

  it('still carries every web URL, unchanged', () => {
    expect(canonicalExternalUrl('https://example.com/a')).toBe('https://example.com/a')
    expect(canonicalExternalUrl('ftp://example.com')).toBeNull()
  })

  it('returns the CANONICAL href, so the checked string is the opened one', () => {
    // Same smuggling gap canonicalWebUrl closes, on the file path too.
    expect(canonicalExternalUrl('file:///tmp/a b.html')).toBe('file:///tmp/a%20b.html')
  })
})

