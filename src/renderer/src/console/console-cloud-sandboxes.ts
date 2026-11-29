import { createCloudSandboxes, type CloudSandboxes } from '../../../shared/cloud-sandboxes'
import type { ConsoleSession, RegistryCall } from './console-session'

export function consoleCloudSandboxes(registry: RegistryCall, session: Pick<ConsoleSession, 'fresh' | 'refused'>): CloudSandboxes {
  return createCloudSandboxes({
    registry: async (path, { method = 'GET', body } = {}) => {
      if (method !== 'GET' && method !== 'POST' && method !== 'DELETE') return { ok: false, reason: 'offline' }
      const token = await session.fresh()
      if (token === null) return { ok: false, reason: 'session-expired' }
      const answer = await registry(method, path, body, { authorization: `Bearer ${token}` })
      if (answer.status === 401) void session.refused()
      if (answer.status === 0) return { ok: false, reason: 'offline' }
      return { ok: true, ...answer }
    }
  })
}
