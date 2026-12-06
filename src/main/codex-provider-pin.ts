import { readdirSync } from 'node:fs'
import path from 'node:path'
import { readFirstLine, sessionIdFromRolloutPath, validCodexSessionRef } from './codex-bind'
import { CODEX_ROUTE_PROVIDER } from './route-env'
import { DIRECT, type CardRoute } from '../shared/route'

const UUID = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const THREAD_ID = new RegExp(`^${UUID}$`, 'i')
const RESUME_ID = new RegExp(`\\sresume\\s+(${UUID})(?=\\s|$)`, 'i')

export function codexResumeRef(ref: string | null | undefined, command: string): string | null {
  if (ref && (THREAD_ID.test(ref) || sessionIdFromRolloutPath(ref))) return ref
  return RESUME_ID.exec(command)?.[1] ?? null
}

function rolloutsForId(id: string, sessionsDir: string): string[] {
  try {
    return readdirSync(sessionsDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && sessionIdFromRolloutPath(entry.name)?.toLowerCase() === id)
      .map((entry) => path.join(entry.parentPath, entry.name))
  } catch {
    return []
  }
}

/** Codex rejects a resume that selects a different provider than its rollout. */
export function codexThreadProvider(ref: string, sessionsDir: string): string | null {
  const id = (THREAD_ID.test(ref) ? ref : sessionIdFromRolloutPath(ref))?.toLowerCase()
  if (!id) return null
  const file = validCodexSessionRef(ref, sessionsDir)
  const provider = file && rolloutProvider(file, id)
  if (provider) return provider
  const providers = new Set(
    rolloutsForId(id, sessionsDir).filter((candidate) => candidate !== file)
      .map((candidate) => rolloutProvider(candidate, id)).filter((candidate) => candidate !== null)
  )
  return providers.size === 1 ? [...providers][0] : null
}

function rolloutProvider(file: string, threadId: string): string | null {
  const line = readFirstLine(file)
  if (!line) return null
  try {
    const meta = JSON.parse(line) as { type?: unknown; payload?: { id?: unknown; session_id?: unknown; model_provider?: unknown } } | null
    const recordedId = meta?.payload?.id ?? meta?.payload?.session_id
    if (typeof recordedId === 'string' && recordedId.toLowerCase() !== threadId) return null
    const provider = meta?.type === 'session_meta' ? meta.payload?.model_provider : null
    // A provider id is a TOML table key; anything else is not passed to a launch line.
    return typeof provider === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(provider) ? provider : null
  } catch {
    return null
  }
}

export function codexRouteFitsThread(provider: string | null, route: CardRoute): boolean {
  return provider === null || (provider === CODEX_ROUTE_PROVIDER) === (route !== DIRECT)
}

/** A saved card or the owner's Codex config may otherwise override the thread's provider. */
export function codexProviderArgs(provider: string): string[] {
  return ['-c', `model_provider=${JSON.stringify(provider)}`]
}

