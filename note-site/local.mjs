const recentMs = 12_000
const hues = [262, 200, 150, 28, 340, 95, 180, 300]

export function hueOf(id) {
  let hash = 0
  for (let index = 0; index < id.length; index += 1) hash = (hash * 31 + id.charCodeAt(index)) >>> 0
  return hues[hash % hues.length]
}

export function cursorsOf(log, line, now = Date.now()) {
  const seen = new Set()
  const names = []
  for (const entry of log) {
    if (!entry.ok || entry.via === 'cookrew' || now - entry.at > recentMs || seen.has(entry.by)) continue
    seen.add(entry.by)
    if (entry.line === line) names.push(entry.by)
  }
  return names
}

/**
 * A sheet's lines by what `of` says of each (its holder, its parent), in the sheet's order; a line it says
 * nothing of is left out. One reading of the lines for every holder, where asking the sheet once for each
 * agent read every line as many times as there are agents.
 */
export function linesBy(lines, of) {
  const by = new Map()
  for (const line of lines) {
    const key = of(line)
    if (!key) continue
    const same = by.get(key)
    if (same) same.push(line)
    else by.set(key, [line])
  }
  return by
}

/** The longest rising run within a list of different numbers, not necessarily side by side. */
export function risingRun(numbers) {
  // ends[n]: where the lowest last number of a rising run of n + 1 numbers is; before[i]: where the one before numbers[i] is.
  const ends = []
  const before = []
  numbers.forEach((number, index) => {
    let low = 0
    let high = ends.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (numbers[ends[middle]] < number) low = middle + 1
      else high = middle
    }
    before[index] = low > 0 ? ends[low - 1] : -1
    ends[low] = index
  })
  const run = []
  for (let index = ends.length > 0 ? ends[ends.length - 1] : -1; index >= 0; index = before[index]) run.push(numbers[index])
  return run.reverse()
}

/**
 * Makes a list of elements read as `now`, a list of [key, body] parts with one element each (a body: the
 * element's HTML, or its text). An element whose part has the key and the body it was drawn from stays as it
 * is, with what a person typed in it; of those, the longest run still in order is not touched at all, so a line
 * that changes or moves costs its own element and not the whole list's. The rest are made anew, or taken away.
 * `drawn` is what is there, in order: each element with the part it was drawn from, or null when it is not
 * this drawing's. `dom` makes an element from a body, puts one before another (before null: at the end), takes
 * one away. Answers what is there afterwards, in order, each element with its part.
 */
export function redrawKeyed(drawn, now, dom) {
  // A key said twice would have one element stand for two parts.
  const said = new Set()
  const parts = now.map(([key, body]) => {
    let own = key
    while (said.has(own)) own = `${own}+`
    said.add(own)
    return [own, body]
  })
  const was = new Map(drawn.filter((d) => d.part).map((d, index) => [d.part[0], { el: d.el, body: d.part[1], index }]))
  const stays = parts.map(([key, body]) => { const old = was.get(key); return old && old.body === body ? old : null })
  const inPlace = new Set(risingRun(stays.filter(Boolean).map((old) => old.index)))
  const kept = new Set(stays.filter(Boolean).map((old) => old.el))
  for (const d of drawn) if (!kept.has(d.el)) dom.remove(d.el)
  // From the end, so that each element is put before one already in its place.
  const out = new Array(parts.length)
  let next = null
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const old = stays[index]
    const el = old ? old.el : dom.make(parts[index][1])
    if (!old || !inPlace.has(old.index)) dom.insertBefore(el, next)
    out[index] = { el, part: parts[index] }
    next = el
  }
  return out
}

/**
 * A sheet's whole document as JSON, in keyed parts: its head, its roster, each of its lines, its end. Said one
 * after another the parts are the JSON of { ...head, roster, lines }, byte for byte; said under each other, as a
 * page says its elements, they are that JSON still.
 */
export function documentParts(head, roster, lines) {
  const open = JSON.stringify(head)
  return [
    ['head', open === '{}' ? '{' : `${open.slice(0, -1)},`],
    ['roster', `"roster":${JSON.stringify(roster)},"lines":[`],
    ...lines.map((line, index) => [`line-${line.id}`, `${index > 0 ? ',' : ''}${JSON.stringify(line)}`]),
    ['end', ']}']
  ]
}

const secret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:AKIA[A-Z0-9]{16}|sk-[\w-]{16,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|xox[baprs]-[\w-]{10,}|AIza[\w-]{35}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})\b|\b(?:password|passwd|secret|token|api[_ -]?key)\s*[:=]\s*\S+/i

export function shareLine(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value) || secret.test(value)) return null
  return value
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>]+/gi, '<link>')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/(^|[\s('"`])(?:[a-z]:\\|~?\/|\\\\)[^\s<>"'`]+/gi, '$1<path>')
    .replace(/\b[\da-f]*(?::[\da-f]*){2,}\b/gi, '<host>')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '<host>')
    .replace(/\b(?:[a-z\d][a-z\d-]*\.)+[a-z]{2,}(?::\d+)?\b/gi, '<host>')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '<token>')
    .trim().slice(0, 160) || null
}

export function snapshotOf(doc) {
  return { items: doc.lines.flatMap((line) => {
    if (line.localOnly || line.via === 'cookrew') return []
    const text = shareLine(line.text)
    if (!text) return []
    return [{ text, status: line.status, result: shareLine(line.result) }]
  }) }
}

const statuses = new Set(['open', 'doing', 'waiting', 'review', 'done'])

export function readSnapshot(value) {
  if (!value || Object.keys(value).length !== 1 || !Array.isArray(value.items) || !value.items.length || value.items.length > 500) return null
  const items = []
  for (const item of value.items) {
    if (!item || Object.keys(item).length !== 3 || !statuses.has(item.status) || typeof item.text !== 'string' ||
      shareLine(item.text) !== item.text || (item.result !== null && (typeof item.result !== 'string' || shareLine(item.result) !== item.result))) return null
    items.push({ text: item.text, status: item.status, result: item.result })
  }
  return { items }
}
