import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { SEALED_ONLY_COPY } from '../src/renderer/src/account-pair-client'
import { PairAction, needsPairing } from '../src/renderer/src/console/PairAction'
import { PATH_BADGE_COPY } from '../src/shared/path-badge'

/**
 * A PAIRING MESSAGE NAMES A WAY THAT EXISTS, AND OFFERS IT (QA 2026-12-04, F2).
 *
 * "Pair this browser with it once (on the machine: your avatar → Devices → Pair a phone)" named
 * a menu no build has, and gave nothing to press. The way that exists: on the machine, New device
 * → A phone shows a code; this browser types it at console.cookrew.dev/pair. Every copy says so
 * (the console, the phone page, the desktop, MyGo's mirrors), and where the page can, it offers
 * that page with a link.
 */

const root = path.resolve(__dirname, '..')
const GONE = /avatar → Devices → Pair a phone|avatar → Pair a phone|Mac’s avatar → Pair a phone/

/** Every source file under these directories (no tests, no generated bundles). */
function sources(dirs: readonly string[], ext: RegExp): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== 'build') walk(full)
      } else if (ext.test(entry.name) && !/_test\.go$|\.test\.tsx?$|p2_replica_stage|assets-bundle/.test(entry.name)) out.push(full)
    }
  }
  for (const dir of dirs) walk(path.join(root, dir))
  return out
}

describe('the pairing messages', () => {
  it('name the way that exists, in every copy: TypeScript and MyGo alike', () => {
    const files = [...sources(['src/renderer/src', 'src/shared', 'src/main'], /\.(ts|tsx)$/), ...sources(['native/app', 'native/core'], /\.go$/)]
    const wrong = files.filter((file) => GONE.test(readFileSync(file, 'utf8'))).map((file) => path.relative(root, file))
    expect(wrong).toEqual([])
  })

  it('the console’s sealed-only sentences that ask for a pairing say New device → A phone', () => {
    for (const sentence of [SEALED_ONLY_COPY.noCode, SEALED_ONLY_COPY.codeReplaced, SEALED_ONLY_COPY.codeUnverified, SEALED_ONLY_COPY.unknown, PATH_BADGE_COPY.sealedOnly]) {
      expect(sentence).toContain('New device → A phone')
    }
  })

  it('a message that asks for a pairing comes with the page to do it on; any other does not', () => {
    expect(needsPairing(SEALED_ONLY_COPY.noCode)).toBe(true)
    expect(needsPairing(SEALED_ONLY_COPY.codeReplaced)).toBe(true)
    expect(needsPairing(SEALED_ONLY_COPY.codeUnverified)).toBe(true)
    expect(needsPairing(SEALED_ONLY_COPY.unknown)).toBe(true)
    expect(needsPairing(SEALED_ONLY_COPY.unopened)).toBe(false)
    expect(needsPairing('Studio Mac is not answering.')).toBe(false)
    const html = renderToStaticMarkup(createElement(PairAction, { message: SEALED_ONLY_COPY.noCode }))
    expect(html).toContain('href="/pair"')
    expect(html).toContain('Pair this device')
    expect(renderToStaticMarkup(createElement(PairAction, { message: 'Studio Mac is not answering.' }))).toBe('')
  })

  it('never promise that signing in opens a sealed-only machine: pairing does (owner 2026-12-05), in TS and MyGo alike', () => {
    const go = ['native/core/console/pass.go', 'native/app/p7_path_badge.go'].map((file) => readFileSync(path.join(root, file), 'utf8')).join('\n')
    for (const sentence of [...Object.values(SEALED_ONLY_COPY), PATH_BADGE_COPY.sealedOnly]) {
      expect(sentence).not.toMatch(/sign(ing)? in|signed in/i)
      // MyGo's console says each one word for word.
      expect(go).toContain(sentence)
    }
  })
})
