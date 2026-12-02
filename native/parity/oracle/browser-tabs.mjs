// The browser card's address bar and title row as the oracle for app/browser_tabs.go and app/url_whatwg.go.
// shared/address-bar.ts · resolveAddress, Node's URL, and BrowserLayer.tsx's private shortUrl/hostOf/pageHeading/
// pageSubhead (copied verbatim below: the module is React's and not exported). stdin: one JSON case per line:
// {op:"resolve", text} → string|null · {op:"url", text} → {href, host, pathname}|null · {op:"title", tab} → [heading, subhead]
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/shared/address-bar.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const { resolveAddress } = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)

// ── BrowserLayer.tsx, verbatim ──
function shortUrl(url) {
  try {
    const u = new URL(url)
    return u.host + (u.pathname !== '/' ? u.pathname : '')
  } catch {
    return url
  }
}
function hostOf(url) {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}
function pageHeading(tab) {
  const title = tab.title?.trim()
  return title && title.length > 0 ? title : shortUrl(tab.url)
}
function pageSubhead(tab) {
  const heading = pageHeading(tab)
  const host = hostOf(tab.url)
  return host && host !== heading ? host : null
}

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  let out
  if (c.op === 'resolve') out = resolveAddress(c.text)
  else if (c.op === 'url') {
    try {
      const u = new URL(c.text)
      out = { href: u.href, host: u.host, pathname: u.pathname }
    } catch {
      out = null
    }
  } else out = [pageHeading(c.tab), pageSubhead(c.tab)]
  process.stdout.write(JSON.stringify(out) + '\n')
}
