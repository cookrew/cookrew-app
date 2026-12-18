// COOKREW ON A MAC WITHOUT NOTARIZATION (12-10): one line, Homebrew, the dmg.
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { macAssets, type Release } from '../registry/src/releases'
import { BREW_COMMAND, INSTALL_COMMAND } from '../registry/src/site-install'
import { buildStaticSite } from '../registry/src/site-static'
import { INSTALL_MACOS_FLOOR, installScript } from '../registry/src/site-install-script'

const DL = 'https://github.com/cookrew/cookrew-app/releases/download/v0.8.34/'
const release: Release = {
  version: '0.8.34',
  tag: 'v0.8.34',
  publishedAt: '2026-12-10T00:00:00Z',
  url: 'https://github.com/cookrew/cookrew-app/releases/tag/v0.8.34',
  assets: [
    { name: 'Cookrew-0.8.34-arm64.dmg', url: `${DL}Cookrew-0.8.34-arm64.dmg`, bytes: 1 },
    { name: 'Cookrew-0.8.34.dmg', url: `${DL}Cookrew-0.8.34.dmg`, bytes: 1 },
    { name: 'Cookrew-0.8.34.exe', url: `${DL}Cookrew-0.8.34.exe`, bytes: 1 }
  ]
}

describe('the install page', () => {
  const files = buildStaticSite({
    release,
    commits: null,
    console: 'https://console.cookrew.dev',
    auth: 'https://auth.cookrew.dev',
    fonts: { 'inter.woff2': new Uint8Array([1]), 'jetbrains-mono.woff2': new Uint8Array([2]) }
  })
  const text = (at: string): string => String(files.get(at) ?? '')

  it('offers the line, the cask and both dmgs, in both languages', () => {
    for (const at of ['install.html', 'zh/install.html']) {
      const body = text(at)
      expect(body).toContain(INSTALL_COMMAND)
      expect(body).toContain(BREW_COMMAND)
      expect(body).toContain(`${DL}Cookrew-0.8.34-arm64.dmg`)
      expect(body).toContain(`${DL}Cookrew-0.8.34.dmg`)
      expect(body).toContain('com.apple.quarantine')
      expect(body).not.toMatch(/<script/i)
    }
  })

  it('serves the script as text, and the front page points at the Intel dmg and the other ways', () => {
    expect(text('install.sh')).toBe(installScript('cookrew/cookrew-app'))
    expect(text('_headers')).toMatch(/\/install\.sh\n {2}Content-Type: text\/plain/)
    expect(text('index.html')).toContain(`${DL}Cookrew-0.8.34.dmg`)
    expect(text('index.html')).toContain('href="/install"')
    expect(text('zh/index.html')).toContain('href="/zh/install"')
  })

  it('names Intel’s dmg apart from Apple silicon’s', () => {
    expect(macAssets(release)).toMatchObject({ arm: { name: 'Cookrew-0.8.34-arm64.dmg' }, intel: { name: 'Cookrew-0.8.34.dmg' } })
  })
})

describe('install.sh', () => {
  const script = installScript('cookrew/cookrew-app')

  it('is plain ASCII sh that parses, and refuses an odd repository name', () => {
    expect(/^[\x09\x0a\x20-\x7e]*$/.test(script)).toBe(true)
    const shell = process.platform === 'win32'
      ? path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../..', 'bin', 'sh.exe')
      : '/bin/sh'
    execFileSync(shell, ['-n'], { input: script })
    expect(script).toContain(`FLOOR="${INSTALL_MACOS_FLOOR}"`)
    expect(() => installScript('a/b; rm -rf ~')).toThrow()
  })

  // The real script against a fake curl and fake system tools: which zip for which chip,
  // the checksum check, and where the app lands.
  describe.runIf(process.platform === 'darwin')('run against a fake release', () => {
    function run(chip: '0' | '1', zipBody: string, sha512: string): { out: string; installed: boolean } {
      const dir = mkdtempSync(path.join(tmpdir(), 'install-sh-'))
      const bin = path.join(dir, 'bin')
      const apps = path.join(dir, 'Apps')
      mkdirSync(bin)
      // A zip holding Cookrew.app/marker with the asked-for body.
      const src = path.join(dir, 'src', 'Cookrew.app')
      mkdirSync(src, { recursive: true })
      writeFileSync(path.join(src, 'marker'), zipBody)
      const zip = path.join(dir, 'release.zip')
      execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', src, zip])
      const feed = [
        'version: 0.8.34',
        'files:',
        '  - url: Cookrew-0.8.34-arm64-mac.zip',
        `    sha512: ${sha512 === 'real' ? execFileSync('/bin/sh', ['-c', `openssl dgst -sha512 -binary '${zip}' | base64`]).toString().trim() : sha512}`,
        '    size: 1',
        '  - url: Cookrew-0.8.34-mac.zip',
        `    sha512: ${sha512 === 'real' ? execFileSync('/bin/sh', ['-c', `openssl dgst -sha512 -binary '${zip}' | base64`]).toString().trim() : sha512}`,
        '    size: 1',
        'path: Cookrew-0.8.34-arm64-mac.zip'
      ].join('\n')
      writeFileSync(path.join(dir, 'feed.yml'), feed)
      const fake = (name: string, body: string): void => {
        writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`)
        chmodSync(path.join(bin, name), 0o755)
      }
      // curl: the feed for latest-mac.yml, else the zip (and say which zip was asked for).
      fake('curl', `for a; do last="$a"; done; case "$last" in *latest-mac.yml) cat '${dir}/feed.yml';; *) echo "GET \${last##*/}" >&2; while [ $# -gt 0 ]; do [ "$1" = -o ] && cp '${zip}' "$2"; shift; done;; esac`)
      fake('sysctl', `echo ${chip}`)
      fake('sw_vers', 'echo 14.6')
      fake('open', 'echo opened >&2')
      const r = spawnSync('/bin/sh', ['-c', script], {
        env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: dir, TMPDIR: dir + '/', COOKREW_APP_DIR: apps },
        encoding: 'utf8'
      })
      try {
        return { out: `${r.stdout}${r.stderr}`, installed: existsSync(path.join(apps, 'Cookrew.app', 'marker')) }
      } finally {
        if (existsSync(path.join(apps, 'Cookrew.app', 'marker'))) expect(readFileSync(path.join(apps, 'Cookrew.app', 'marker'), 'utf8')).toBe(zipBody)
        rmSync(dir, { recursive: true, force: true })
      }
    }

    it('installs Apple silicon’s zip on Apple silicon and Intel’s on Intel', () => {
      for (const [chip, zip] of [['1', 'Cookrew-0.8.34-arm64-mac.zip'], ['0', 'Cookrew-0.8.34-mac.zip']] as const) {
        const r = runVerbose(chip)
        expect(r.err).toContain(`GET ${zip}`)
        expect(r.installed).toBe(true)
      }
    })

    it('installs nothing when the download does not match the checksum', () => {
      const r = run('1', 'tampered', 'AAAA')
      expect(r.installed).toBe(false)
      expect(r.out).toContain('does not match')
    })

    function runVerbose(chip: '0' | '1'): { err: string; installed: boolean } {
      const r = run(chip, `cookrew ${chip}`, 'real')
      return { err: r.out, installed: r.installed }
    }
  })
})
