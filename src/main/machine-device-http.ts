import { PAIR_PATHS } from '../shared/account-pair'
import { isRelayedRoute } from '../shared/machine-relay'
import type { AdmittedDeviceStore } from './admitted-devices'
import { bearerToken } from './mobile-http'

export const MACHINE_KEY_REFUSED = 'machine key refused'

interface MachineDeviceHttpDeps {
  admits(deviceId: string): boolean
  forgotten(deviceId: string): boolean
  readonly admitted: Pick<AdmittedDeviceStore, 'deviceFor' | 'live'>
}

/** A sealed desktop can pair with its account grant. Other API calls also need its own machine key. */
export function machineDeviceHttp(deps: MachineDeviceHttpDeps, deviceId: string, method: string, path: string, headers: Readonly<Record<string, string>>): boolean | 'unauthorized' {
  if (!path.startsWith('/api/') || !isRelayedRoute(path.slice(1)) || !deps.admits(deviceId)) return false
  const pathname = path.split('?')[0]
  const forgotten = deps.forgotten(deviceId)
  if (pathname === PAIR_PATHS.begin || pathname === PAIR_PATHS.offer) {
    return !forgotten && method === 'POST' && path === pathname
  }
  if (forgotten) return 'unauthorized'
  const token = bearerToken({ headers })
  const admitted = token !== null && deps.admitted.deviceFor(token) === deviceId && deps.admitted.live().some((device) => device.deviceId === deviceId && device.via === 'machine')
  return admitted || 'unauthorized'
}
