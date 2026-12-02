// ?scene=<name>: the bridge answers P1's account:* (and other) channels from
// account-scenes.json, which the Go parity test answers from too. A channel
// `area:verbName` is the api method `areaVerbName` (preload/index.ts), with
// the preload's few spellings that do not follow the rule.
import scenes from './account-scenes.json'

const SPELLING: Record<string, string> = { oauth: 'OAuth' }
/** Channels whose api method does not follow area+Verb (preload/index.ts). */
const METHOD: Record<string, string> = { 'launch-settings:status': 'launchSettings', 'launch-settings:save': 'saveLaunchSettings' }

export function methodOf(channel: string): string {
  if (METHOD[channel]) return METHOD[channel]
  const [area, verb] = channel.split(':')
  const head = Object.entries(SPELLING).reduce((v, [from, to]) => (v.startsWith(from) ? to + v.slice(from.length) : v), verb)
  return area + head.charAt(0).toUpperCase() + head.slice(1)
}

/** "$ago:<ms>" → now − ms, everywhere in a value. */
export function dated<T>(value: T, now: number): T {
  if (typeof value === 'string' && value.startsWith('$ago:')) return (now - Number(value.slice(5))) as T
  if (Array.isArray(value)) return value.map((v) => dated(v, now)) as T
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, dated(v, now)])) as T
  return value
}

export function installScene(api: Record<string, unknown>, name: string | null): void {
  if (!name) return
  const scene = (scenes as Record<string, Record<string, unknown>>)[name]
  if (!scene) throw new Error(`no scene ${name}`)
  const now = Date.now()
  // The marker the account surface looks for: an owner window.
  api.accountClaim = () => Promise.reject(new Error('the reference page claims nothing'))
  for (const [channel, value] of Object.entries(scene)) {
    if (!channel.includes(':')) continue
    const v = dated(value, now)
    // "$pending": a call that never answers (a browser trip still out).
    api[methodOf(channel)] = v === '$pending' ? () => new Promise(() => undefined) : () => Promise.resolve(v)
  }
}
