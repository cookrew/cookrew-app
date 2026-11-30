// THE PAGE REPLICA'S HOST DOCUMENT (replica/replica-host-doc.ts).
//
// The phone draws a copy of a site's DOM. The copy must never run the site's
// scripts and never reach the network: the host is a blob: document that says
// so in its own policy, in a frame sandboxed without scripts. Real enforcement
// is proven in Chrome (replica-render.integration.test.ts); this checks what
// the document and the frame are made of.
import { describe, expect, it } from 'vitest'
import {
  HOST_STYLE,
  REPLICA_HOST_CSP,
  REPLICA_SANDBOX,
  createReplicaHost,
  replicaHostHtml
} from '../src/renderer/src/replica/replica-host-doc'

const EXACT_CSP = "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline' blob:; font-src blob: data:; media-src blob:"

describe('the policy', () => {
  it('is exactly the design: nothing by default, pictures/styles/fonts/media only from blob: or data:', () => {
    expect(REPLICA_HOST_CSP).toBe(EXACT_CSP)
  })

  it('names no script source, no network scheme and no origin', () => {
    expect(REPLICA_HOST_CSP).not.toMatch(/script-src|unsafe-eval|connect-src|frame-src|'self'|https?:|wss?:|\*/)
  })
})

describe('the host document', () => {
  const html = replicaHostHtml()

  it('carries the policy in a meta tag and nothing else', () => {
    const tags = [...html.matchAll(/<([!a-zA-Z][^\s>]*)/g)].map((match) => match[1].toLowerCase())
    expect(tags).toEqual(['!doctype', 'meta'])
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${EXACT_CSP}">`)
  })

  it('has no script, no event handler attribute and no URL', () => {
    expect(html).not.toMatch(/<script|\son[a-z]+=|javascript:|https?:|src=|href=/i)
  })
})

describe('the sandbox', () => {
  it('is same-origin only: no scripts, forms, popups, top navigation or downloads', () => {
    expect(REPLICA_SANDBOX).toBe('allow-same-origin')
    expect(REPLICA_SANDBOX).not.toMatch(/allow-scripts|allow-forms|allow-popups|allow-top-navigation|allow-modals|allow-downloads/)
  })
})

/** The smallest DOM createReplicaHost touches, recording what was done in what order. */
function fakeWorld(): {
  container: HTMLElement
  frame: () => FakeFrame
  done: string[]
  urls: { createObjectURL: (blob: Blob) => string; revokeObjectURL: (url: string) => void }
  blobs: Blob[]
  revoked: string[]
} {
  const done: string[] = []
  const blobs: Blob[] = []
  const revoked: string[] = []
  let made: FakeFrame | null = null
  const container = {
    ownerDocument: {
      createElement: (tag: string) => {
        done.push(`create ${tag}`)
        made = new FakeFrame(done)
        return made
      }
    },
    appendChild: (child: unknown) => {
      done.push('append')
      return child
    }
  } as unknown as HTMLElement
  return {
    container,
    frame: () => made!,
    done,
    blobs,
    revoked,
    urls: {
      createObjectURL: (blob: Blob) => {
        blobs.push(blob)
        return `blob:test/${blobs.length}`
      },
      revokeObjectURL: (url: string) => void revoked.push(url)
    }
  }
}

class FakeDoc {
  readonly head = { children: [] as { tag: string; textContent: string }[], appendChild: (el: { tag: string; textContent: string }) => this.head.children.push(el) }
  constructor(readonly policy: string | null) {}
  querySelector(selector: string): { getAttribute: (name: string) => string | null } | null {
    if (!selector.startsWith('meta[http-equiv') || this.policy === null) return null
    return { getAttribute: (name: string) => (name === 'content' ? this.policy : null) }
  }
  createElement(tag: string): { tag: string; textContent: string } {
    return { tag, textContent: '' }
  }
}

class FakeFrame {
  readonly attributes = new Map<string, string>()
  readonly style: Record<string, string> = {}
  contentDocument: FakeDoc | null = null
  removed = false
  private load: (() => void) | null = null
  constructor(private readonly done: string[]) {}
  setAttribute(name: string, value: string): void {
    this.done.push(`attr ${name}`)
    this.attributes.set(name, value)
  }
  set src(value: string) {
    this.done.push('src')
    this.attributes.set('src', value)
  }
  addEventListener(type: string, listener: () => void): void {
    if (type === 'load') this.load = listener
  }
  removeEventListener(): void {
    this.load = null
  }
  remove(): void {
    this.removed = true
  }
  loaded(doc: FakeDoc): void {
    this.contentDocument = doc
    this.load?.()
  }
}

describe('createReplicaHost', () => {
  it('sandboxes the frame before it is given its document or put on the page', () => {
    const world = fakeWorld()
    createReplicaHost(world.container, world.urls)
    const frame = world.frame()
    expect(frame.attributes.get('sandbox')).toBe('allow-same-origin')
    const sandboxAt = world.done.indexOf('attr sandbox')
    expect(sandboxAt).toBeGreaterThan(-1)
    expect(sandboxAt).toBeLessThan(world.done.indexOf('src'))
    expect(sandboxAt).toBeLessThan(world.done.indexOf('append'))
    expect(frame.attributes.get('referrerpolicy')).toBe('no-referrer')
  })

  it('loads exactly the host document, as text/html, from a blob: URL', async () => {
    const world = fakeWorld()
    createReplicaHost(world.container, world.urls)
    expect(world.blobs).toHaveLength(1)
    expect(world.blobs[0].type).toBe('text/html;charset=utf-8')
    expect(await world.blobs[0].text()).toBe(replicaHostHtml())
    expect(world.frame().attributes.get('src')).toBe('blob:test/1')
  })

  it('is ready on the load of a document that carries the policy, which the parent then styles with DOM calls', async () => {
    const world = fakeWorld()
    const host = createReplicaHost(world.container, world.urls)
    const doc = new FakeDoc(REPLICA_HOST_CSP)
    world.frame().loaded(doc)
    expect(await host.ready).toBe(doc)
    expect(doc.head.children).toEqual([{ tag: 'style', textContent: HOST_STYLE }])
    expect(world.revoked).toEqual(['blob:test/1'])
  })

  it('a load of any other document (no policy, another policy) is not the host', async () => {
    const world = fakeWorld()
    const host = createReplicaHost(world.container, world.urls)
    let settled = false
    void host.ready.then(() => (settled = true))
    world.frame().loaded(new FakeDoc(null))
    world.frame().loaded(new FakeDoc("default-src *"))
    await Promise.resolve()
    expect(settled).toBe(false)
    const ours = new FakeDoc(REPLICA_HOST_CSP)
    world.frame().loaded(ours)
    expect(await host.ready).toBe(ours)
  })

  it('dispose takes the frame off the page and lets the URL go', () => {
    const world = fakeWorld()
    const host = createReplicaHost(world.container, world.urls)
    host.dispose()
    expect(world.frame().removed).toBe(true)
    expect(world.revoked).toEqual(['blob:test/1'])
  })

  it('the host style hides the recorder cursor and draws the replica frame borderless', () => {
    expect(HOST_STYLE).toMatch(/\.replayer-mouse/)
    expect(HOST_STYLE).toMatch(/iframe\{[^}]*border:0/)
    expect(HOST_STYLE).not.toMatch(/url\(|@import/)
  })
})
