/**
 * THE CONSOLE'S ADDRESS IS WHERE YOU ARE (0.6.0).
 *
 * console.cookrew.dev is one static page; its host answers every path with the
 * same index.html and the page reads the level from the address:
 *
 *   /                              the account's machines (?sandbox=<id>: selected shared sandbox)
 *   /d/<machine>                   that machine's workspaces
 *   /d/<machine>/w/<ws>            that workspace's agents (?side=items: its artifacts)
 *   /d/<machine>/w/<ws>/a/<agent>  that agent's card (?full=1: its full view)
 *   /d/<machine>/w/<ws>?side=items&item=<id>  that artifact's full view
 *   /auth/complete?code&state      where the sign-in page hands back
 *   /invite#<token>                a room's invite link (also /invite/<token>): the Join page
 *
 * So a refresh, a shared link and the back key land on the level the address
 * names, and nothing about the level is kept in storage. An address is never
 * a credential: the code on the way back from sign-in is read once and the
 * page moves off it (console-session.ts).
 *
 * Pure: no window, no history. console-router.ts is the part that touches them.
 */
import { isMachineId } from '../../../shared/machine-relay'

export type ConsoleSide = 'agents' | 'items'

export type ConsoleRoute =
  | { readonly kind: 'devices'; readonly selectedSandbox?: string }
  | {
      readonly kind: 'machine'
      readonly machine: string
      readonly workspace: string | null
      readonly agent: string | null
      readonly side: ConsoleSide
      /**
       * The agent's full view rather than its card: a face pressed twice on the
       * devices level (owner 2026-11-28). Not in the address; the step the view
       * takes there writes the address it stands at.
       */
      readonly full?: boolean
      /**
       * An artifact's full view (side 'items'): a notification pressed for an
       * artifact an agent made or changed (owner 2026-11-29). Read from the
       * address; the step the view takes there writes the address it stands at.
       */
      readonly item?: string
    }
  | { readonly kind: 'auth-complete'; readonly code: string | null; readonly state: string | null; readonly error: string | null }
  /**
   * A room's invite link (shared/room-invites.ts). The token is NOT part of the
   * route: the wiring takes it off the address at boot (console-invite-token.ts)
   * and the address stays `/invite`, so no history entry, reload or return from
   * sign-in ever carries it.
   */
  | { readonly kind: 'invite' }

export type MachineRoute = Extract<ConsoleRoute, { kind: 'machine' }>

export const DEVICES_ROUTE: ConsoleRoute = { kind: 'devices' }
export const INVITE_ROUTE: ConsoleRoute = { kind: 'invite' }

/** A workspace's or an agent's id as an app mints it: one path segment of plain characters, nothing to decode. */
const PLAIN_ID = /^[A-Za-z0-9_-]{1,64}$/

const segmentsOf = (pathname: string): string[] => pathname.split('/').filter((part) => part !== '')

/** The route an address names. Anything unreadable is the machines: this page is what every path is answered with. */
export function parseConsoleRoute(pathname: string, search = ''): ConsoleRoute {
  const parts = segmentsOf(pathname)
  if (parts.length === 2 && parts[0] === 'auth' && parts[1] === 'complete') {
    const query = new URLSearchParams(search)
    return { kind: 'auth-complete', code: query.get('code'), state: query.get('state'), error: query.get('error') }
  }
  // `/invite` and `/invite/<token>`: whatever follows is the token's, never the route's.
  if (parts[0] === 'invite' && parts.length <= 2) return INVITE_ROUTE
  if (parts.length === 0) {
    const selectedSandbox = new URLSearchParams(search).get('sandbox')
    return isMachineId(selectedSandbox) ? { kind: 'devices', selectedSandbox } : DEVICES_ROUTE
  }
  if (parts[0] !== 'd' || !isMachineId(parts[1]?.toLowerCase())) return DEVICES_ROUTE
  const machine = parts[1].toLowerCase()
  if (parts.length === 2) return { kind: 'machine', machine, workspace: null, agent: null, side: 'agents' }
  if (parts[2] !== 'w' || !PLAIN_ID.test(parts[3] ?? '')) return DEVICES_ROUTE
  const workspace = parts[3]
  if (parts.length === 4) {
    const query = new URLSearchParams(search)
    const side: ConsoleSide = query.get('side') === 'items' ? 'items' : 'agents'
    const item = side === 'items' ? query.get('item') : null
    return { kind: 'machine', machine, workspace, agent: null, side, ...(item !== null && PLAIN_ID.test(item) ? { item } : {}) }
  }
  if (parts.length !== 6 || parts[4] !== 'a' || !PLAIN_ID.test(parts[5])) return DEVICES_ROUTE
  const full = new URLSearchParams(search).get('full') === '1'
  return { kind: 'machine', machine, workspace, agent: parts[5], side: 'agents', ...(full ? { full: true } : {}) }
}

/** The address of a route. The way back from sign-in has none: the page never goes there by itself. */
export function consoleRoutePath(route: ConsoleRoute): string {
  if (route.kind === 'devices' && route.selectedSandbox) return `/?sandbox=${route.selectedSandbox}`
  if (route.kind === 'invite') return '/invite'
  if (route.kind !== 'machine') return '/'
  const base = `/d/${route.machine}`
  if (route.workspace === null) return base
  if (route.agent !== null) return `${base}/w/${route.workspace}/a/${route.agent}`
  if (route.side !== 'items') return `${base}/w/${route.workspace}`
  // An artifact's own full view (a BOARD row): `?side=items&item=<id>`, read back by parseConsoleRoute.
  return `${base}/w/${route.workspace}?side=items${route.item !== undefined ? `&item=${route.item}` : ''}`
}

/** One level out: what the back of a level is when there is no history to go back through. */
export function routeOut(route: ConsoleRoute): ConsoleRoute {
  if (route.kind !== 'machine') return DEVICES_ROUTE
  if (route.agent !== null) return { ...route, agent: null }
  if (route.workspace !== null) {
    // An artifact's full view backs out to its workspace's artifacts, then to the machine.
    if (route.item !== undefined) return { kind: 'machine', machine: route.machine, workspace: route.workspace, agent: null, side: 'items' }
    return { ...route, workspace: null, side: 'agents' }
  }
  return DEVICES_ROUTE
}

const fullOf = (route: ConsoleRoute): boolean => route.kind === 'machine' && route.full === true

/** The same place: the same address and, for an agent, its card or its full view (`full` is not in the address). */
export const sameRoute = (a: ConsoleRoute, b: ConsoleRoute): boolean => consoleRoutePath(a) === consoleRoutePath(b) && a.kind === b.kind && fullOf(a) === fullOf(b)
