// Types for apps.mjs: the apps the Note host serves, read by the local gallery and cookrew.dev/apps.
export interface App {
  id: string
  name: string
  glyph: string
  category: string
  tagline: string
  about: string
  players: string
  /** The page's path before the workspace or table slug, e.g. "/g/". */
  prefix: string
  /** The Cookrew browser card name the rules address. */
  card: string
  /** One example command: [input id, value]. */
  example: readonly [string, string]
  verbs: readonly string[]
  /** Where the app opens on the Note host online, and one line on how. */
  online: { path: string; label: string; how: string }
}
export const APPS: readonly App[]
export function appById(id: string): App | null
export function openCommand(app: App, origin: string, slug: string): string
export function galleryPage(options: { origin: string; slug: string; hosted?: boolean }): string
