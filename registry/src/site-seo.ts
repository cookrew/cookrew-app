import type { Release } from './releases'
import { LEGAL_PUBLISHED } from './site-legal-entity'
import { DEFINITION, FACTS, GITHUB_REPO, LISTED_FEATURES, SITE_NAME, SITE_ORIGIN, type Faq } from './site-content'
import { BRAND_COLORS, BRAND_ICON_PNG, BRAND_NAME, BRAND_SHORT_NAME } from './site-brand'

/**
 * WHAT A MACHINE READS — structured data and the crawl files.
 *
 * Every JSON-LD block here says, in schema.org's vocabulary, exactly what the
 * page says in prose: the same definition, the same price.
 * One `@id` per entity, on every page, so an engine that reads three pages
 * sees one Cookrew and not three. Nothing is claimed here that the page does
 * not show.
 */

export const ORG_ID = `${SITE_ORIGIN}/#organization`
export const APP_ID = `${SITE_ORIGIN}/#software`

export function organization(): Record<string, unknown> {
  return {
    '@type': 'Organization',
    '@id': ORG_ID,
    name: SITE_NAME,
    url: SITE_ORIGIN,
    logo: `${SITE_ORIGIN}/favicon.svg`,
    sameAs: [GITHUB_REPO]
  }
}

export function softwareApplication(release: Release | null): Record<string, unknown> {
  return {
    '@type': 'SoftwareApplication',
    '@id': APP_ID,
    name: SITE_NAME,
    description: DEFINITION,
    url: SITE_ORIGIN,
    applicationCategory: 'DeveloperApplication',
    operatingSystem: FACTS.platforms.join(', '),
    license: 'https://opensource.org/licenses/MIT',
    codeRepository: GITHUB_REPO,
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    author: { '@id': ORG_ID },
    ...(release
      ? {
          softwareVersion: release.version,
          datePublished: release.publishedAt.slice(0, 10),
          downloadUrl: release.assets.map((a) => a.url)
        }
      : {})
  }
}

export function faqPage(items: readonly Faq[]): Record<string, unknown> {
  return {
    '@type': 'FAQPage',
    mainEntity: items.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a }
    }))
  }
}

export function breadcrumbs(items: readonly { name: string; path: string }[]): Record<string, unknown> {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: `${SITE_ORIGIN}${item.path}`
    }))
  }
}

export function webPage(input: { path: string; name: string; description: string }): Record<string, unknown> {
  return {
    '@type': 'WebPage',
    '@id': `${SITE_ORIGIN}${input.path}`,
    url: `${SITE_ORIGIN}${input.path}`,
    name: input.name,
    description: input.description,
    isPartOf: { '@type': 'WebSite', url: SITE_ORIGIN, name: SITE_NAME, publisher: { '@id': ORG_ID } },
    about: { '@id': APP_ID }
  }
}

/** One <script type="application/ld+json"> with a graph of the blocks given. */
export function jsonLd(blocks: readonly Record<string, unknown>[]): string {
  const graph = { '@context': 'https://schema.org', '@graph': blocks }
  // `<` is escaped so a value can never close the script element.
  return `<script type="application/ld+json">${JSON.stringify(graph).replace(/</g, '\\u003c')}</script>`
}

/* ── the crawl files ─────────────────────────────────────────────────────── */

export function robotsTxt(): string {
  return ['User-agent: *', 'Allow: /', 'Disallow: /v1/', `Sitemap: ${SITE_ORIGIN}/sitemap.xml`, ''].join('\n')
}

/** Every page of the static site that an engine should read: the front page, a page per feature, the legal pages when published. */
export function sitemapXml(): string {
  const entries: { path: string; priority: number }[] = [
    { path: '/', priority: 1 },
    { path: '/apps', priority: 0.8 },
    { path: '/install', priority: 0.9 },
    // /start and /features are anchors on the homepage; a fragment is not a
    // sitemap URL, and the redirects cover old links.
    ...LISTED_FEATURES.map((f) => ({ path: `/features/${f.slug}`, priority: 0.7 })),
    // The same pages in Chinese (site-lang.ts).
    { path: '/zh/', priority: 0.9 },
    { path: '/zh/apps', priority: 0.7 },
    { path: '/zh/install', priority: 0.8 },
    ...LISTED_FEATURES.map((f) => ({ path: `/zh/features/${f.slug}`, priority: 0.6 })),
    ...(LEGAL_PUBLISHED
      ? [
          { path: '/privacy', priority: 0.3 },
          { path: '/terms', priority: 0.3 }
        ]
      : [])
  ]
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries.map((e) => `<url><loc>${esc(SITE_ORIGIN + e.path)}</loc><priority>${e.priority}</priority></url>`),
    '</urlset>',
    ''
  ].join('\n')
}

/** The favicon: gulpill 咕噜皮's square icon on its paper tile (site-brand.ts). */
export { FAVICON_SVG } from './site-brand'

/** The app's name and icon as a browser installs it: the brand's (site-brand.ts), on its paper. `frames` is where the PNG icon is served (site-shell.ts · SITE_FRAMES). */
export function webManifest(frames: string): string {
  return JSON.stringify({
    name: BRAND_NAME,
    short_name: BRAND_SHORT_NAME,
    description: DEFINITION,
    start_url: '/',
    display: 'browser',
    background_color: BRAND_COLORS.paper,
    theme_color: BRAND_COLORS.paper,
    icons: [
      { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' },
      { src: `${frames}${BRAND_ICON_PNG}`, sizes: '512x512', type: 'image/png' }
    ]
  })
}

