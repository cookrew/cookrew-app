/**
 * A PAGE NOBODY LOOKS AT IS ASKED FOR LESS MOTION.
 *
 * The TODO board's page ran 106 endless animations (a caret beside every holder, a ring round a
 * working face) in a card with no viewer. A page with one running animation draws every frame:
 * its Chrome held 6.4% of a core for them, and sent this daemon 93 KB of picture a second for
 * nobody (measured 2026-12-26). The page's own `prefers-reduced-motion` rule stops them all, so
 * that is what its Chrome is told while nobody looks at the card: 1.6%, and no picture at all.
 *
 * Only a page known to take the preference as rest is told (`takesRest`): another site may read
 * it as more than motion, and remember it.
 */

/** What a page at rest is told: the media feature its own rule answers. */
const REST_MEDIA = [{ name: 'prefers-reduced-motion', value: 'reduce' }]

/** A page of a card, as far as its rest goes. */
export interface RestPage {
  readonly url: string
  readonly closing?: boolean
  readonly cdp: { send(method: string, params?: Record<string, unknown>): Promise<unknown> }
}

export class PageRest {
  /** What each page was last told, one record per telling. A page never told anything is not in it. */
  private readonly told = new WeakMap<RestPage, { readonly rest: boolean }>()

  constructor(private readonly takesRest: (url: string) => boolean) {}

  /** The pages of one card: at rest while nobody looks at it, moving again as soon as someone does. */
  sync(pages: Iterable<RestPage>, seen: boolean): void {
    for (const page of pages) this.tell(page, !seen && this.takesRest(page.url))
  }

  /**
   * A page at rest on its way to another address. One that does not take the preference as
   * rest is told to move first, so that it never reads what was said to the page before it.
   */
  goingTo(page: RestPage, url: string): void {
    if (this.told.get(page)?.rest === true && !this.takesRest(url)) this.tell(page, false)
  }

  /** Said once per change of the answer. */
  private tell(page: RestPage, rest: boolean): void {
    const before = this.told.get(page)
    if ((before?.rest ?? false) === rest || page.closing) return
    const telling = { rest }
    this.told.set(page, telling)
    void page.cdp
      .send('Emulation.setEmulatedMedia', { features: rest ? REST_MEDIA : [] })
      // Not said after all: the next asking says it again. A telling made since stands.
      .catch(() => {
        if (this.told.get(page) !== telling) return
        if (before) this.told.set(page, before)
        else this.told.delete(page)
      })
  }
}
