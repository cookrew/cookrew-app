// Types for presets.mjs: the preset games of cookrew.dev/play.
export interface Preset { id: string; name: string; glyph: string; kind: string; players: string; about: string; zh: { kind: string; players: string; about: string }; prompt: string; script: string; files: string[] }
export const PLAY_ORIGIN: string
export const TABLE_ORIGIN: string
export const PRESETS: Preset[]
export const PLAY_FILES: [string, string][]
export function playbook(): string
