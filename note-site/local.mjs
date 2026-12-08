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
