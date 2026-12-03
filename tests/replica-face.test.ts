// THE CONSOLE CARD'S FACE: NATIVE REPLICA OR THE PICTURE (replica/ReplicaFrame.tsx).
//
// The picture view is frozen at 0.6.97. With the flag off nothing about it
// changes: the browser layer renders MobileBrowserFrame itself, no replica code
// runs and no replica module is loaded by it. With the flag on, a phone's web
// card gets the replica over the picture, and a badge says which one is drawn.
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { replicaBadge, replicaFaceFor, replicaFit } from '../src/renderer/src/replica/replica-face'
import { replicaLineAllowed, replicaPath } from '../src/renderer/src/replica/replica-line'

const renderer = path.join(__dirname, '..', 'src', 'renderer', 'src')
const read = (...parts: string[]): string => readFileSync(path.join(renderer, ...parts), 'utf8')

describe('which face a card gets', () => {
  it('is the picture whenever the flag is off', () => {
    for (const client of ['remote', 'desktop', 'demo'] as const) {
      for (const vphone of [false, true]) {
        expect(replicaFaceFor({ client, vphone, enabled: false }), `${client} ${vphone}`).toBe('picture')
      }
    }
  })

  it('is the replica only for a web page on the phone/console, with the flag on', () => {
    expect(replicaFaceFor({ client: 'remote', vphone: false, enabled: true })).toBe('replica')
    // The desktop draws its own Chrome over a port at full rate; a use card (a screen, a phone) has no DOM.
    expect(replicaFaceFor({ client: 'desktop', vphone: false, enabled: true })).toBe('picture')
    expect(replicaFaceFor({ client: 'demo', vphone: false, enabled: true })).toBe('picture')
    expect(replicaFaceFor({ client: 'remote', vphone: true, enabled: true })).toBe('picture')
  })
})

describe('the picture path is untouched when the flag is off', () => {
  const layer = read('BrowserLayer.tsx')

  it('the browser layer picks MobileBrowserFrame itself unless the face is the replica or the layout stream', () => {
    expect(layer).toMatch(/const FACES: Record<LiveFace, typeof MobileBrowserFrame> = \{\s*picture: MobileBrowserFrame,\s*replica: ReplicaFrame,\s*layout: LayoutFrame\s*\}/)
    expect(layer).toMatch(/const Face = FACES\[replicaFaceFor\(\{ client, vphone, enabled: replicaEnabled\(\), layout: layoutEnabled\(\) \}\)\]/)
  })

  it('the headless stream case passes the very props it always did', () => {
    const at = layer.indexOf("case 'headless-stream'")
    const body = layer.slice(at, layer.indexOf("case 'vphone-off'"))
    for (const prop of [
      'browserId={browserId}',
      'open={zoomed}',
      'streamEnabled',
      'phoneScreen={parseUseUrl(tab.url)?.phoneScreen === true}',
      "desktopStreamToken={client === 'desktop' ? desktopStreamToken : null}",
      'fallback="loading"',
      'actions={zoomed && !vphone ? <OpenExternal url={tab.url} className="browser-frame-btn" /> : null}'
    ]) {
      expect(body, prop).toContain(prop)
    }
  })

  it('no module of the picture view imports the replica', () => {
    const picture = ['MobileBrowserFrame.tsx', 'useBrowserStream.ts', 'frame-painter.ts', 'browser-stream.ts', 'stream-line.ts', path.join('path', 'bridge-socket.ts')]
    for (const file of picture) expect(read(file), file).not.toMatch(/from '[^']*replica/)
  })

  it('rrweb is loaded only when a replica starts: one dynamic import, no static one anywhere', () => {
    const dir = path.join(renderer, 'replica')
    const sources = readdirSync(dir).filter((file) => /\.tsx?$/.test(file) && file !== 'rrweb.vendor.ts')
    const statics = sources.filter((file) => /from '\.\/rrweb\.vendor'/.test(read('replica', file)))
    expect(statics).toEqual([])
    expect(read('replica', 'rrweb-replayer.ts')).toContain("import('./rrweb.vendor')")
    expect(read('BrowserLayer.tsx')).not.toMatch(/rrweb/)
  })

  it('the vendored rrweb names its version and its MIT licence', () => {
    const head = read('replica', 'rrweb.vendor.ts').slice(0, 2000)
    expect(head).toMatch(/rrweb 2\.2\.2/)
    expect(head).toMatch(/MIT/)
    expect(head).toMatch(/@ts-nocheck/)
  })
})

describe('the badge', () => {
  it('says native only while the replica is drawn', () => {
    expect(replicaBadge({ kind: 'native', gen: 1, vw: 390, vh: 844, title: 'x' })).toEqual({ text: '原生', why: null })
  })

  it('says picture, and why, otherwise', () => {
    expect(replicaBadge({ kind: 'loading' })?.text).toBe('画面')
    const reasons = ['page', 'overflow', 'unsteady', 'broken', 'closed', 'unsealed', 'timeout', 'refused'] as const
    for (const reason of reasons) {
      const badge = replicaBadge({ kind: 'picture', reason })
      expect(badge?.text, reason).toBe('画面')
      expect(badge?.why, reason).toBeTruthy()
    }
    // Every reason says something of its own.
    expect(new Set(reasons.map((reason) => replicaBadge({ kind: 'picture', reason })?.why)).size).toBe(reasons.length)
  })

  it('says what kept the copy from being drawn: too slow, or a line that never connected', () => {
    expect(replicaBadge({ kind: 'picture', reason: 'timeout' })?.why).toBe('原生载入超时')
    expect(replicaBadge({ kind: 'picture', reason: 'refused' })?.why).toBe('原生线路未接通')
    expect(replicaBadge({ kind: 'picture', reason: 'closed' })?.why).toBe('原生线路断开')
  })

  it('is not shown at all with the replica off', () => {
    expect(replicaBadge({ kind: 'off' })).toBeNull()
  })
})

describe('fitting the replica in the card', () => {
  it('lays out at the page viewport and scales to fit, centred', () => {
    expect(replicaFit({ w: 390, h: 700 }, 390, 700)).toEqual({ scale: 1, left: 0, top: 0, width: 390, height: 700 })
    expect(replicaFit({ w: 195, h: 600 }, 390, 700)).toEqual({ scale: 0.5, left: 0, top: 125, width: 390, height: 700 })
    expect(replicaFit({ w: 800, h: 700 }, 390, 700)).toEqual({ scale: 1, left: 205, top: 0, width: 390, height: 700 })
  })

  it('an unmeasured box or viewport is drawn unscaled at the corner', () => {
    expect(replicaFit({ w: 0, h: 0 }, 390, 700)).toEqual({ scale: 1, left: 0, top: 0, width: 390, height: 700 })
    expect(replicaFit({ w: 300, h: 300 }, 0, 0)).toEqual({ scale: 1, left: 0, top: 0, width: 300, height: 300 })
  })
})

describe('the replica line', () => {
  it("is the card's own replica socket on the Mac", () => {
    expect(replicaPath('card 1/x')).toBe('/api/browser/card%201%2Fx/replica')
  })

  it('goes only sealed on the relay, or direct; never in the clear through cookrew.dev', () => {
    expect(replicaLineAllowed({ rtc: true, relay: false, sealed: false })).toBe(true)
    expect(replicaLineAllowed({ rtc: false, relay: false, sealed: false })).toBe(true)
    expect(replicaLineAllowed({ rtc: false, relay: true, sealed: true })).toBe(true)
    expect(replicaLineAllowed({ rtc: false, relay: true, sealed: false })).toBe(false)
  })
})
