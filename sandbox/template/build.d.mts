export const TEMPLATE_VERSION: number
export const LIVE_ALIAS: string
export const CHROME_PATH: string
export function templateAlias(given: string | undefined): string
export function readEmbedEnv(file: string): { apiKey: string; apiUrl: string; sandboxUrl?: string }
export function cookrewMembers(dir: string): string[]
/** An e2b TemplateBuilder (the SDK's type, kept loose so this file needs no import of it). */
export function deviceTemplate(ctx: string): import('e2b').TemplateBuilder
